"""Exercise browser playback, discovery and offline features on a local subpath."""

import argparse
from base64 import b64encode
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from math import sin, tau
from pathlib import Path
import re
from shutil import copytree, ignore_patterns
from struct import pack
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit
import wave

from playwright.sync_api import expect, sync_playwright


def audio_fixture():
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        output.writeframes(bytes(8000 * 2 * 20))
    return buffer.getvalue()


def module_fixture():
    header = bytearray(1084)
    header[:12] = b"Antenna Test"
    header[42:50] = bytes([0, 32, 0, 64, 0, 0, 0, 32])
    header[950] = 1
    header[1080:] = b"M.K."
    pattern = bytearray(1024)
    pattern[0:4] = bytes([1, 172, 16, 0])
    return bytes(header + pattern + bytes([96] * 32 + [160] * 32))


def midi_fixture(percussion=False, long=False):
    header = b"MThd" + pack(">IHHH", 6, 1, 2, 96)
    tempo = bytes.fromhex("00 ff 51 03 07 a1 20 60 ff 51 03 0f 42 40 00 ff 2f 00")
    status = "99" if percussion else "90"
    melody = bytes.fromhex(f"00 {status} 23 64 60 23 00 00 24 64 60 24 00 00 ff 2f 00")
    if long:
        melody = melody[:-4] + bytes.fromhex(f"82 95 40 {status} 30 64 60 30 00 00 ff 2f 00")
    return header + b"".join(b"MTrk" + pack(">I", len(track)) + track for track in (tempo, melody))


def sid_fixture():
    header = bytearray(124)
    header[:22] = b"PSID" + pack(">HHHHHHHI", 2, len(header), 0x1000, 0x1000, 0x1014, 1, 1, 0)
    return bytes(header) + bytes.fromhex("a9098d01d4a9008d05d4a9f08d06d4a9118d04d46060")


RSS = """<rss version="2.0"><channel><title>Test publisher</title><item>
<title>First fixture article</title><guid>one</guid>
<link>https://fixture.example/articles/one</link>
<description><![CDATA[<p>First paragraph.</p><p>Second paragraph.</p><script>never shown</script>]]></description>
</item></channel></rss>"""
PODCAST = """<rss version="2.0"><channel><title>Fixture podcast</title><item>
<title>Fixture episode</title><guid>episode</guid>
<link>https://fixture.example/episodes/one</link>
<description>How the fixture was made.</description>
<enclosure url="https://fixture.example/episode.wav" type="audio/wav"/>
</item><item>
<title>Older fixture episode</title><guid>old-episode</guid>
<pubDate>Fri, 02 Jan 2026 12:00:00 GMT</pubDate>
</item><item>
<title>Newest fixture episode</title><guid>new-episode</guid>
<pubDate>Sat, 03 Jan 2026 12:00:00 GMT</pubDate>
</item></channel></rss>"""
OPML = """<opml version="2.0"><body><outline text="Additional fixture feed"
xmlUrl="https://fixture.example/extra.xml" /></body></opml>"""
CHAT_CONVERSATION = "https://chatgpt.com/c/11111111-2222-4333-8444-555555555555"


class QuietHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        try:
            self.serve_request()
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            pass

    def serve_request(self):
        if self.path.rsplit("/", 1)[-1] != "_test_audio.wav":
            return super().do_GET()
        audio = audio_fixture()
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(audio)))
        self.end_headers()
        self.wfile.write(audio)

    def log_message(self, format, *args):
        pass


def layout_button(page, label):
    return page.get_by_role("group", name="View layout").get_by_role("button", name=label)


def prompt_at(link):
    page = link.page
    page.evaluate("""address => {
        localStorage.setItem('antenna-chatgpt-conversation', address);
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {writeText: async () => { throw new DOMException('Denied', 'NotAllowedError'); }}
        });
    }""", CHAT_CONVERSATION)
    try:
        link.click()
        dialog = page.get_by_role("dialog", name="Copy prompt for ChatGPT")
        expect(dialog.get_by_role("link", name="Open conversation")).to_have_attribute("href", CHAT_CONVERSATION)
        prompt = dialog.get_by_role("textbox", name="Prompt to copy").input_value()
        dialog.get_by_role("button", name="Cancel", exact=True).click()
        return prompt
    finally:
        page.evaluate("delete navigator.clipboard")


def stale_app_shell(browser, base):
    context = browser.new_context(service_workers="block")
    page = context.new_page()

    def send_stale_page(route):
        response = route.fetch()
        html = re.sub(r'app\.js\?v=\d+', 'app.js?v=33', response.text())
        html = re.sub(r'<a\b[^>]*\bid="ask-track"[^>]*></a>', '', html)
        route.fulfill(response=response, body=html)

    page.route(base, send_stale_page)
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Classic Vinyl HD")).to_be_visible()
    expect(page.locator("#ask-track")).to_be_attached()
    expect(page.locator("#ask-track")).to_be_hidden()
    page.route("https://icecast.walmradio.com:8443/classic", lambda route:
        route.fulfill(body=audio_fixture(), content_type="audio/wav"))
    page.get_by_role("button", name="Play station", exact=True).click()
    expect(page.get_by_role("link", name="Ask ChatGPT about current audio")).to_be_visible()
    context.close()


def run(browser, base, output, offline_audio):
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    fixtures = {
        "https://fixture.example/reader.xml": RSS,
        "https://fixture.example/podcast.xml": PODCAST,
        "https://itunes.apple.com/search": json.dumps({"results": [
            {"collectionName": "Fixture podcast", "artistName": "Fixture producer",
             "feedUrl": "https://fixture.example/podcast.xml"},
            {"collectionName": "Blocked fixture podcast", "collectionId": 42,
             "feedUrl": "https://fixture.example/blocked.xml"},
            {"collectionName": "Fixture podcast without metadata", "feedUrl": "https://fixture.example/unavailable.xml"}
        ]}),
        "https://itunes.apple.com/lookup": json.dumps({"results": [
            {"kind": "podcast", "trackName": "Blocked fixture podcast"},
            {"kind": "podcast-episode", "trackName": "Episode from Apple", "releaseDate": "2026-01-04T12:00:00Z"}
        ]}),
        "https://raw.githubusercontent.com/feedrule/indexer/output/topic/retro-gaming/feeds.opml": OPML,
    }
    context.add_init_script(f"""(() => {{
        const fixtureResponses = {json.dumps(fixtures)};
        // Use a real local WAV so WebKit's media backend can load it without interception.
        const mediaSrc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
        Object.defineProperty(HTMLMediaElement.prototype, 'src', {{
            ...mediaSrc,
            set(value) {{
                mediaSrc.set.call(this, value === 'https://icecast.walmradio.com:8443/classic' ?
                    new URL('./_test_audio.wav', location.href).href : value);
            }},
        }});
        const networkFetch = window.fetch.bind(window);
        window.fetch = (input, options) => {{
            const url = new URL(input instanceof Request ? input.url : input, location.href);
            if (url.origin === location.origin && url.pathname === '/status-json.xsl') {{
                return Promise.resolve(new Response('{{"icestats":{{"source":[]}}}}'));
            }}
            if (['/blocked.xml', '/unavailable.xml'].includes(url.pathname)) return Promise.reject(new TypeError('Feed blocked'));
            const body = fixtureResponses[url.origin + url.pathname];
            if (body && navigator.onLine) {{
                if (url.pathname === '/search' && url.hostname === 'itunes.apple.com') {{
                    window.podcastSearchCount = (window.podcastSearchCount || 0) + 1;
                }}
                return Promise.resolve(new Response(body));
            }}
            if (url.href === 'https://fixture.example/episode.wav') {{
                return networkFetch('./_test_audio.wav', options);
            }}
            return networkFetch(input, options);
        }};
    }})();""")
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    cors = {"Access-Control-Allow-Origin": "*"}
    page.route("**/json/stations/search?*", lambda route: route.fulfill(json=[], headers=cors))
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Discover radio")).to_be_visible()
    expect(page.get_by_role("heading", name="Classic Vinyl HD")).to_be_visible()
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    manifest = page.evaluate("fetch('./manifest.webmanifest').then(r=>r.json())")
    assert manifest["display"] == "standalone" and len(manifest["icons"]) >= 2
    if output:
        page.wait_for_timeout(350)
        page.screenshot(path=str(output / "antenna-web-desktop.png"), animations="disabled")
    expect(layout_button(page, "Tile view")).to_have_attribute("aria-pressed", "true")
    page.get_by_role("button", name="Play station").click()
    expect(page.locator("#play-pause")).to_have_accessible_name("Pause")
    page.wait_for_function("document.getElementById('audio').currentTime > 0")
    expand = page.get_by_role("button", name="Expand Now Playing")
    expand.click()
    cover = page.get_by_role("dialog", name="Now playing")
    expect(cover.get_by_role("heading", name="Classic Vinyl HD")).to_be_visible()
    expect(cover.get_by_text("Live radio", exact=True)).to_be_visible()
    expect(cover.get_by_role("region", name="Stream details")).to_be_visible()
    expect(cover.locator("#player-art")).to_be_visible()
    expect(cover.get_by_role("button", name="Collapse player")).to_be_focused()
    assert not cover.get_by_role("button", name="Collapse player").inner_text()
    expect(cover.get_by_role("button", name="Pause", exact=True)).to_be_enabled()
    expect(cover.get_by_role("slider", name="Seek")).to_have_count(0)
    cover.get_by_role("button", name="Mute", exact=True).click()
    expect(cover.get_by_role("button", name="Unmute")).to_be_visible()
    cover.get_by_role("button", name="Unmute").click()
    if output:
        page.screenshot(path=str(output / "antenna-now-playing-desktop.png"), animations="disabled")
    before = page.locator("#audio").evaluate("audio => ({time:audio.currentTime, source:audio.src})")
    page.keyboard.press("Escape")
    expect(cover).to_be_hidden()
    expect(expand).to_be_focused()
    assert page.locator("#audio").evaluate("(audio, before) => !audio.paused && audio.src === before.source && audio.currentTime >= before.time", before)
    expand.press("Enter")
    expect(cover.get_by_role("heading", name="Classic Vinyl HD")).to_be_visible()
    cover.get_by_role("button", name="Collapse player").click()
    expect(cover).to_be_hidden()
    layout_button(page, "List view").focus()
    layout_button(page, "List view").press("Enter")
    expect(layout_button(page, "List view")).to_be_focused()
    expect(page.locator(".station-grid .card-play").first).to_have_css("display", "flex")
    expect(page.locator("#play-pause")).to_have_accessible_name("Pause")
    page.get_by_role("button", name="Pause Classic Vinyl HD").click()
    expect(page.locator("#play-pause")).to_have_accessible_name("Play")
    page.get_by_role("button", name="Save featured station").click()
    page.get_by_role("link", name="Favorites", exact=True).click()
    expect(page.get_by_role("heading", name="Favorites")).to_be_visible()
    expect(layout_button(page, "Tile view")).to_have_attribute("aria-pressed", "true")
    layout_button(page, "List view").click()
    expect(page.locator(".station-grid .card-play").first).to_have_css("display", "flex")
    expect(page.get_by_role("button", name="Play Classic Vinyl HD")).to_be_visible()
    page.get_by_role("link", name="Settings", exact=True).filter(visible=True).click()
    expect(page.get_by_role("heading", name="Settings", exact=True)).to_be_visible()
    page.get_by_label("Gruvbox theme").select_option("light")
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    page.get_by_role("link", name="Podcasts", exact=True).click()
    expect(layout_button(page, "List view")).to_have_attribute("aria-pressed", "true")
    podcast_search = page.get_by_role("searchbox", name="Search podcasts")
    podcast_search.fill("Fixture")
    podcast_show = page.get_by_role("button", name="Fixture podcast Fixture producer", exact=True)
    latest = page.locator(".podcast-results .result-row").filter(has=podcast_show).get_by_role("group", name="Latest episode")
    expect(page.locator(".podcast-columns")).to_be_visible()
    expect(latest).to_contain_text("Newest fixture episode")
    expect(latest.locator("time")).to_have_attribute("datetime", "2026-01-03T12:00:00.000Z")
    expect(page.get_by_text("Episode from Apple", exact=True)).to_be_visible()
    expect(page.get_by_text("Episode details unavailable", exact=True)).to_be_visible()
    layout_button(page, "Tile view").click()
    expect(page.locator(".podcast-columns")).to_be_hidden()
    expect(latest).to_contain_text("Newest fixture episode")
    podcast_show.click()
    podcast_prompt = prompt_at(page.get_by_role("link", name="Ask ChatGPT about Fixture podcast", exact=True))
    assert 'Podcast: "Fixture podcast"' in podcast_prompt and 'Creator: "Fixture producer"' in podcast_prompt
    episode_prompt = prompt_at(page.get_by_role("link", name="Ask ChatGPT about Fixture episode", exact=True))
    assert 'Episode: "Fixture episode"' in episode_prompt and "brief overview of this podcast episode" in episode_prompt
    assert 'Show notes excerpt: "How the fixture was made."' in episode_prompt
    page.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'BrowserBack', bubbles:true, cancelable:true}))")
    expect(podcast_search).to_have_value("Fixture")
    expect(latest).to_contain_text("Newest fixture episode")
    searches = page.evaluate("window.podcastSearchCount")
    page.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'BrowserRefresh', bubbles:true, cancelable:true}))")
    page.wait_for_function("count => window.podcastSearchCount > count", arg=searches)
    expect(podcast_search).to_have_value("Fixture")
    expect(latest).to_contain_text("Newest fixture episode")
    podcast_show.click()
    page.get_by_role("button", name="Subscribe", exact=True).click()
    expect(page.locator(".result-list")).to_have_css("display", "grid")
    page.get_by_role("button", name="Download Fixture episode").click()
    expect(page.get_by_role("button", name="Remove download of Fixture episode")).to_be_visible()
    page.get_by_role("link", name="Signals", exact=True).click()
    expect(page.get_by_role("button", name="All feeds", exact=True)).to_have_attribute("aria-pressed", "true")
    expect(layout_button(page, "List view")).to_have_attribute("aria-pressed", "true")
    layout_button(page, "Tile view").click()
    page.get_by_role("button", name="Discover feeds", exact=True).click()
    page.get_by_role("searchbox", name="Search RSS feeds").fill("retro gaming")
    page.get_by_role("button", name="Load more", exact=True).click()
    expect(page.get_by_role("button", name="Retro Dodo", exact=False).first).to_be_visible()
    page.get_by_role("button", name="Find more online").click()
    expect(page.get_by_role("heading", name="Feedrule results")).to_be_visible()
    expect(page.get_by_role("button", name="Additional fixture feed retro gaming")).to_be_visible()
    page.get_by_role("button", name="Add feed", exact=True).click()
    page.get_by_label("RSS feed URL").fill("https://fixture.example/reader.xml")
    page.get_by_role("button", name="Preview feed").click()
    page.get_by_role("button", name="Follow", exact=True).click()
    expect(page.locator(".result-list")).to_have_css("display", "grid")
    page.get_by_role("button", name="First fixture article Test publisher").click()
    assert page.locator(".article-text").inner_text() == "First paragraph.\n\nSecond paragraph."
    page.get_by_role("button", name="Save offline").click()
    expect(page.get_by_role("button", name="Remove saved copy")).to_be_visible()
    context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    expect(page.get_by_role("heading", name="First fixture article")).to_be_visible()
    page.get_by_role("link", name="Stations", exact=True).click()
    page.get_by_role("link", name="Signals", exact=True).click()
    page.get_by_role("button", name="Saved articles").click()
    expect(layout_button(page, "Tile view")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".result-list")).to_have_css("display", "grid")
    page.get_by_role("button", name="First fixture article Test publisher").click()
    expect(page.get_by_role("heading", name="First fixture article")).to_be_visible()
    expect(page.get_by_role("link", name="Ask ChatGPT", exact=True)).to_be_visible()
    page.get_by_role("link", name="Podcasts", exact=True).click()
    page.get_by_role("button", name="Downloads", exact=True).click()
    expect(layout_button(page, "Tile view")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".result-list")).to_have_css("display", "grid")
    if offline_audio:
        page.evaluate("""() => {
            const match = Cache.prototype.match;
            Cache.prototype.match = function(key, ...args) {
                if (!String(key).includes('/downloaded/')) return match.call(this, key, ...args);
                Cache.prototype.match = match;
                return new Promise((resolve) => {
                    window.releaseDownload = () => resolve(match.call(this, key, ...args));
                });
            };
        }""")
    page.get_by_role("button", name="Fixture episode Downloaded").click()
    if offline_audio:
        page.wait_for_function("typeof window.releaseDownload === 'function'")
        page.get_by_role("link", name="Chipplayer", exact=True).click()
        expect(page.get_by_role("heading", name="Chipplayer", exact=True)).to_be_visible()
        expect(page.locator(".player")).to_be_visible()
        page.get_by_role("link", name="Podcasts", exact=True).click()
        expect(page.get_by_role("heading", name="Podcasts", exact=True)).to_be_visible()
        page.evaluate("window.releaseDownload()")
    expect(page.locator("#audio")).to_have_attribute("src", re.compile(r"/downloaded/"))
    assert page.evaluate("""async () => {
        const url = document.getElementById('audio').src;
        const response = await fetch(url, {headers: {Range: 'bytes=0-15'}});
        return response.status === 206 && (await response.arrayBuffer()).byteLength === 16;
    }""")
    if offline_audio:
        page.wait_for_function("""document.getElementById('audio').currentTime > 0 ||
            document.getElementById('audio').error ||
            document.getElementById('track-detail').textContent === 'Press Play to listen'""")
        media_error = page.evaluate("""() => {
            const error = document.getElementById('audio').error;
            return error ? `${error.code}: ${error.message}` : null;
        }""")
        assert media_error is None, media_error
        if page.locator("#track-detail").inner_text() == "Press Play to listen":
            page.get_by_role("button", name="Play", exact=True).click()
        page.wait_for_function("document.getElementById('audio').currentTime > 0")
        expand.click()
        expect(cover.get_by_role("heading", name="Fixture episode", exact=True)).to_be_visible()
        seek = cover.get_by_role("slider", name="Seek")
        expect(seek).to_be_visible()
        seek.fill("8")
        page.wait_for_function("document.getElementById('audio').currentTime >= 8")
        cover.get_by_role("button", name="Collapse player").click()
        expect(cover).to_be_hidden()
        expect(page.locator(".player #position")).to_be_visible()
    page.get_by_role("link", name="Favorites", exact=True).click()
    expect(layout_button(page, "List view")).to_have_attribute("aria-pressed", "true")
    page.get_by_role("link", name="Stations", exact=True).click()
    expect(layout_button(page, "List view")).to_have_attribute("aria-pressed", "true")
    assert not errors, errors
    context.close()


def mobile(browser, base, output):
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Classic Vinyl HD")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    expect(page.get_by_role("link", name="Signals", exact=True)).to_be_visible()
    page.get_by_role("button", name="Expand Now Playing").tap()
    cover = page.get_by_role("dialog", name="Now playing")
    expect(cover.get_by_role("heading", name="Nothing playing")).to_be_visible()
    expect(cover.get_by_role("slider", name="Volume")).to_be_visible()
    assert cover.evaluate("dialog => dialog.scrollWidth === dialog.clientWidth")
    if output:
        page.screenshot(path=str(output / "antenna-now-playing-mobile.png"), animations="disabled")
    cover.get_by_role("button", name="Collapse player").tap()
    expect(cover).to_be_hidden()
    layout_button(page, "List view").tap()
    expect(page.locator(".shelf .station-grid").first).to_have_css("grid-auto-flow", "row")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    layout_button(page, "Tile view").tap()
    expect(page.locator(".shelf .station-grid").first).to_have_css("grid-auto-flow", "column")
    if output:
        page.wait_for_timeout(300)
        page.screenshot(path=str(output / "antenna-web-mobile.png"), animations="disabled")
    page.close()


def navigation_preferences(browser, base):
    default = ["stations", "favorites", "podcasts", "otr", "chipplayer", "signals"]
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    page = context.new_page()
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Discover radio")).to_be_visible()
    tabs = page.locator("#navigation [data-nav]")
    order = "tabs => tabs.map(tab => tab.dataset.nav)"
    def expect_order(tab_page, expected):
        tab_page.wait_for_function("""expected => {
            const order = [...document.querySelectorAll('#navigation [data-nav]')].map(tab => tab.dataset.nav);
            return order.join(',') === expected.join(',');
        }""", arg=expected)
    assert tabs.evaluate_all(order) == default
    signals = page.locator('#navigation [data-nav="signals"]')
    stations = page.locator('#navigation [data-nav="stations"]')
    start, finish = signals.bounding_box(), stations.bounding_box()
    page.mouse.move(start["x"] + start["width"] / 2, start["y"] + start["height"] / 2)
    page.mouse.down()
    page.mouse.move(finish["x"] + finish["width"] / 2, finish["y"] + finish["height"] / 4, steps=12)
    page.mouse.up()
    expect_order(page, ["signals", *default[:-1]])
    expect(stations).to_have_attribute("aria-current", "page")
    stations.focus()
    stations.press("Control+Shift+ArrowDown")
    expect_order(page, ["signals", "favorites", "stations", *default[2:-1]])
    expect(stations).to_be_focused()

    page.get_by_role("link", name="Settings", exact=True).filter(visible=True).click()
    landing = page.get_by_role("combobox", name="Landing page")
    expect(landing).to_have_value("stations")
    landing.select_option("chipplayer")
    page.get_by_role("button", name="Reorder tabs").click()
    dialog = page.get_by_role("dialog", name="Reorder tabs")
    dialog.get_by_role("button", name="Move Chipplayer up").click()
    expect_order(page, ["signals", "favorites", "stations", "podcasts", "chipplayer", "otr"])
    dialog.get_by_role("button", name="Close", exact=True).click()
    page.reload(wait_until="domcontentloaded")
    expect(landing).to_have_value("chipplayer")

    launched = context.new_page()
    launched.goto(base, wait_until="domcontentloaded")
    expect(launched.get_by_role("heading", name="Chipplayer", exact=True)).to_be_visible()
    assert launched.locator("#navigation [data-nav]").evaluate_all(order) == tabs.evaluate_all(order)
    launched.goto(base + "#signals", wait_until="domcontentloaded")
    expect(launched.get_by_role("button", name="All feeds", exact=True)).to_be_visible()
    shared = urlencode({"station": "https://fixture.example/launch.mp3", "name": "Shared Station"})
    launched.goto(f"{base}?{shared}", wait_until="domcontentloaded")
    expect(launched.get_by_role("button", name="Play Shared Station")).to_be_visible()
    landing.select_option("history")
    launched.goto(base, wait_until="domcontentloaded")
    expect(launched.get_by_role("heading", name="History", exact=True)).to_be_visible()
    context.close()

    touch = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    page = touch.new_page()
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Discover radio")).to_be_visible()
    session = touch.new_cdp_session(page)
    start, finish = [page.locator(f'#navigation [data-nav="{tab}"]').bounding_box() for tab in ("stations", "signals")]
    x0, x1 = start["x"] + start["width"] / 2, finish["x"] + finish["width"] * .75
    y = start["y"] + start["height"] / 2
    session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x0, "y": y}]})
    for step in range(1, 8):
        session.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x0 + (x1 - x0) * step / 7, "y": y}]})
    session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    expect_order(page, [*default[1:], "stations"])
    page.get_by_role("link", name="Signals", exact=True).tap()
    expect(page.get_by_role("button", name="All feeds", exact=True)).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.get_by_role("link", name="Settings", exact=True).filter(visible=True).tap()
    page.get_by_role("button", name="Reorder tabs").tap()
    dialog = page.get_by_role("dialog", name="Reorder tabs")
    expect(dialog).to_be_visible()
    assert dialog.evaluate("node => node.scrollWidth === node.clientWidth")
    touch.close()


def library_and_offline_reader(browser, base):
    context = browser.new_context()
    feed = "https://fixture.example/library-race.xml"
    fixture = "<rss><channel><title>Shared Fixture</title><item><title>Available Offline</title><guid>offline</guid><description>Cached text.</description></item></channel></rss>"
    context.add_init_script(f"""(() => {{
      const fetchFromNetwork = window.fetch.bind(window);
      window.fetch = (input, options) => navigator.onLine && String(input) === {json.dumps(feed)} ?
        Promise.resolve(new Response({json.dumps(fixture)}, {{headers:{{'Content-Type':'application/rss+xml'}}}})) :
        fetchFromNetwork(input, options);
    }})();""")
    radio = context.new_page()
    radio.goto(base + "#stations")
    expect(radio.get_by_role("heading", name="Discover radio")).to_be_visible()
    worker_controlling_page = "navigator.serviceWorker.controller?.state === 'activated'"
    radio.wait_for_function(worker_controlling_page)
    reader = context.new_page()
    reader.goto(f"{base}?{urlencode({'feed':feed})}#signals", wait_until="domcontentloaded")
    # Give a newly opened tab a controlled navigation before the offline checks.
    if reader.evaluate("navigator.serviceWorker.controller === null"):
        reader.reload(wait_until="domcontentloaded")
    reader.wait_for_function(worker_controlling_page)
    expect(reader.get_by_role("heading", name="Shared Fixture", exact=True)).to_be_visible()
    reader.get_by_role("button", name="Follow", exact=True).click()
    expect(reader.get_by_role("button", name="Unfollow", exact=True)).to_be_visible()
    radio.locator("#volume").evaluate("node => {node.value = 0.55; node.dispatchEvent(new Event('input'));}")
    radio.wait_for_function("async () => (await (await import('./library.js?v=1')).readLibrary()).settings?.volume === 0.55")
    assert radio.evaluate("async () => (await (await import('./library.js?v=1')).readLibrary()).follows[0].url") == feed
    # A build 41 window can still write its legacy snapshot while the new app is open.
    radio.evaluate("""() => localStorage.setItem('antenna-library-v1', JSON.stringify({
      follows:[], settings:{accent:'teal', volume:0.8}, favorites:[{kind:'radio',id:'old-window',title:'Old window station',url:'https://fixture.example/radio.mp3'}]
    }))""")
    reader.wait_for_function("() => document.documentElement.dataset.accent === 'teal'")
    assert reader.evaluate("async () => (await (await import('./library.js?v=1')).readLibrary()).settings.volume") == 0.55
    assert reader.evaluate("async () => (await (await import('./library.js?v=1')).readLibrary()).favorites[0].id") == 'old-window'
    reader.get_by_role("link", name="Stations", exact=True).click()
    reader.get_by_role("link", name="Signals", exact=True).click()
    story = reader.get_by_role("button", name="Available Offline", exact=False)
    story.focus()
    story.press("Enter")
    expect(reader.get_by_role("heading", name="Available Offline", exact=True)).to_be_visible()
    reader.go_back()
    expect(story).to_be_focused()
    reader.wait_for_function("async () => (await (await import('./library.js?v=1')).recentFeeds()).length > 0")
    context.set_offline(True)
    reader.reload(wait_until="domcontentloaded")
    expect(story).to_be_visible()
    reader.evaluate("""async () => {
      const cache = await caches.open('antenna-web-downloads-v1');
      const item = {id:'interrupted-save', kind:'episode', title:'Recovered episode', url:'https://fixture.example/show.mp3', size:4};
      await cache.put('./downloaded/interrupted-save', new Response('test', {headers:{'Content-Type':'audio/mpeg'}}));
      localStorage.setItem('antenna-offline-library-v1', JSON.stringify({items:[{...item,id:'missing-file'}],
        pending:{item,type:'audio/mpeg'}, revision:''}));
    }""")
    reader.goto(base + "#settings", wait_until="domcontentloaded")
    reader.reload(wait_until="domcontentloaded")
    reader.wait_for_function("() => JSON.parse(localStorage.getItem('antenna-offline-library-v1')).items[0]?.id === 'interrupted-save'")
    expect(reader.get_by_text(re.compile(r"^1 episode saved for offline listening\b"))).to_be_visible()
    context.close()


def programme_startup(browser, base):
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    delayed = []
    page.route("**/data/feeds.json", lambda route: delayed.append(route))
    with page.expect_request("**/data/feeds.json"):
        page.goto(base + "#settings", wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Settings", exact=True)).to_be_visible()
    expect(page.locator("#catalogue-counts")).to_contain_text("RSS sources loading")
    assert delayed
    delayed[0].fulfill(status=503)
    expect(page.locator("#catalogue-counts")).to_contain_text("RSS sources unavailable")
    page.get_by_role("link", name="Signals", exact=True).click()
    expect(page.get_by_text("The directory is unavailable.", exact=False)).to_be_visible()
    context.close()


def chip_progressive_playback(browser, base):
    page = browser.new_page()
    source = "https://chiptune.app/catalog/Fixtures/Progressive%20MIDI.mid"
    cors = {"Access-Control-Allow-Origin":"*"}
    page.route("https://chiptune.app/api/search?*", lambda route: route.fulfill(headers=cors, json={"items":[
        {"file":"Fixtures/Progressive MIDI.mid", "song_id":"progressive-midi", "href":source}]}))
    page.route(source, lambda route: route.fulfill(headers=cors, content_type="audio/midi", body=midi_fixture(long=True)))
    page.goto(base + "#chipplayer")
    page.get_by_role("searchbox").fill("Progressive MIDI")
    page.get_by_role("button", name="Play Progressive MIDI", exact=True).click()
    page.wait_for_function("document.querySelector('#elapsed').textContent !== '0:00'")
    assert page.locator("#audio").get_attribute("src") is None  # The AudioWorklet supplies the audible blocks.
    page.get_by_role("button", name="Pause", exact=True).click()
    el = page.get_by_role("slider", name="Seek")
    el.evaluate("input => { for (const position of [20, 365]) { input.value = position; input.dispatchEvent(new Event('input')); } }")
    page.wait_for_function("document.querySelector('#audio').currentTime >= 365")
    assert page.locator("#audio").evaluate("audio => audio.paused")
    page.close()


def radio_discovery(browser, base):
    context = browser.new_context(viewport={"width": 320, "height": 740}, is_mobile=True, has_touch=True)
    page = context.new_page()
    long_genre = "synthwave" * 12
    cinema = {"name": "Cinema Channel", "tags": "film score", "url_resolved": "https://fixture.example/cinema.mp3"}
    pixel = {"name": "Pixel Radio", "tags": "synthwave,video game music", "url_resolved": "https://fixture.example/pixel.mp3"}
    dance = {"name": "Dance Radio", "tags": "synthwave,dance", "url_resolved": "https://fixture.example/dance.mp3"}
    headers = {"Access-Control-Allow-Origin": "*"}

    def station_search(route):
        params = parse_qs(urlsplit(route.request.url).query)
        name = params.get("name", [""])[0].lower()
        tag = params.get("tag", [""])[0].lower()
        other_tag = params.get("tagList", [""])[0].lower()
        stations = [
            row for row in (cinema, pixel, dance)
            if name in row["name"].lower() and tag in row["tags"] and other_tag in row["tags"]
        ]
        route.fulfill(json=stations, headers=headers)

    page.route("**/json/stations/search?*", station_search)
    page.route("**/json/tags/synthwave?*", lambda route: route.fulfill(
        json=[{"name": long_genre, "stationcount": 4}], headers=headers
    ))
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Discover radio")).to_be_visible()

    if page.evaluate("document.fullscreenEnabled"):
        page.get_by_role("button", name="Enter fullscreen").click()
        page.wait_for_function("document.fullscreenElement === document.documentElement")
        page.keyboard.press("Control+Shift+F")
        page.wait_for_function("document.fullscreenElement === null")
        expect(page.get_by_role("button", name="Enter fullscreen")).to_be_visible()
        page.keyboard.press("Control+Shift+F")
        page.wait_for_function("document.fullscreenElement === document.documentElement")
        page.get_by_role("button", name="Exit fullscreen").click()
        page.wait_for_function("document.fullscreenElement === null")

    search = page.get_by_role("searchbox", name="Search stations or genres")
    search.fill("Soundtracks")
    expect(page.get_by_role("button", name="Play Cinema Channel")).to_be_visible()
    expect(page.get_by_role("button", name="Play Classic FM Movies")).to_be_visible()
    expect(page.get_by_role("button", name="Play Pixel Radio")).to_have_count(0)
    search.fill("")

    more = page.get_by_role("button", name="More genres")
    more.click()
    picker = page.get_by_role("dialog", name="Filter by genre")
    genre_search = picker.get_by_role("searchbox", name="Search genres")
    expect(genre_search).to_be_focused()
    genre_search.fill("video game")
    picker.get_by_role("button", name="Video game music", exact=True).click()
    expect(more).to_be_focused()
    expect(page.get_by_role("button", name="Play Rainwave Game")).to_be_visible()

    search.fill("synthwave")
    expect(page.get_by_role("button", name="Play Pixel Radio")).to_be_visible()
    expect(page.get_by_role("button", name="Play Dance Radio")).to_have_count(0)
    search.fill("Rainwave")
    expect(page.get_by_role("button", name="Play Rainwave Game")).to_be_visible()
    expect(page.get_by_role("button", name="Play Pixel Radio")).to_have_count(0)
    search.fill("")

    more.click()
    genre_search.fill("synthwave")
    picker.get_by_role("button", name=long_genre).click()
    expect(page.get_by_role("button", name=long_genre)).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_role("heading", name=long_genre)).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth && innerWidth === 320")

    context.set_offline(True)
    more.click()
    genre_search.fill("soundtrack")
    picker.get_by_role("button", name="Soundtracks", exact=True).click()
    expect(page.get_by_role("button", name="Play Classic FM Movies")).to_be_visible()
    expect(page.get_by_role("button", name="Play Klassik Radio Movie")).to_be_visible()
    context.close()


def stream_recovery(browser, base):
    page = browser.new_page(viewport={"width": 320, "height": 740}, is_mobile=True, has_touch=True)
    page.clock.install()
    headers = {"Access-Control-Allow-Origin": "*"}
    stalled_url = "https://fixture.example/stalled.wav"
    alternate_url = "https://fixture.example/backup.wav"
    broken_url = "https://fixture.example/old.wav"
    old_zeno_url = "https://stream-159.zeno.fm/qb1zvsykm98uv?zt=expired"
    zeno_url = "https://stream.zeno.fm/qb1zvsykm98uv"
    live365_url = "https://streaming.live365.com/a35569"
    station = {"name": "Backup Radio", "url_resolved": stalled_url, "url": alternate_url, "codec": "MP3", "bitrate": 256}
    refreshed = {"stationuuid": "refresh-station", "name": "Changing Radio", "url_resolved": broken_url}
    page.route("**/json/stations/search?*", lambda route: route.fulfill(json=[station, refreshed], headers=headers))
    stalled = []
    page.route(stalled_url, lambda route: stalled.append(route))
    for url in (alternate_url, zeno_url):
        page.route(url, lambda route: route.fulfill(body=audio_fixture(), content_type="audio/wav", headers=headers))
    page.route(broken_url, lambda route: route.fulfill(status=404))
    page.route(live365_url, lambda route: route.fulfill(status=401))

    def open_station(url, name):
        page.goto(f"{base}?{urlencode({'station': url, 'name': name})}#stations", wait_until="domcontentloaded")
        page.get_by_role("button", name=f"Play {name}").click()

    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Discover radio", exact=True)).to_be_visible()
    page.get_by_role("searchbox", name="Search stations or genres").fill("Backup Radio")
    backup = page.get_by_role("button", name="Play Backup Radio")
    with page.expect_request(stalled_url):
        backup.click()
    page.locator("#play-pause").click()
    expect(backup).to_be_visible()
    page.clock.fast_forward(11000)
    expect(page.locator("#audio")).not_to_have_attribute("src", alternate_url)
    with page.expect_request(stalled_url):
        backup.click()
    page.clock.fast_forward(11000)
    expect(page.locator("#audio")).to_have_attribute("src", alternate_url)
    page.wait_for_function("document.getElementById('audio').currentTime > 0")
    assert len(stalled) == 2
    page.get_by_role("button", name="Expand Now Playing").tap()
    cover = page.get_by_role("dialog", name="Now playing")
    stream = cover.get_by_role("region", name="Stream details")
    expect(stream.locator("code")).to_have_text(alternate_url)
    expect(stream.get_by_text("WAV", exact=True)).to_be_visible()
    expect(stream.get_by_text("256 kbps", exact=False)).to_have_count(0)
    assert cover.evaluate("dialog => dialog.scrollWidth === dialog.clientWidth")
    cover.get_by_role("button", name="Collapse player").tap()
    expect(cover).to_be_hidden()

    search = page.get_by_role("searchbox", name="Search stations or genres")
    search.fill("Changing Radio")
    page.get_by_role("button", name="Play Changing Radio").click()
    expect(page.locator("#track-detail")).to_have_text("Stream unavailable")
    refreshed["url_resolved"] = alternate_url
    search.fill("Changing")
    page.get_by_role("button", name="Play Changing Radio").click()
    expect(page.locator("#audio")).to_have_attribute("src", alternate_url)
    page.wait_for_function("document.getElementById('audio').currentTime > 0")

    open_station(old_zeno_url, "Saved Zeno stream")
    expect(page.locator("#audio")).to_have_attribute("src", zeno_url)
    page.wait_for_function("document.getElementById('audio').currentTime > 0")

    open_station(live365_url, "Terminal Tranquility")
    expect(page.locator("#track-detail")).to_have_text("Stream unavailable")
    link = page.get_by_role("link", name="Open Live365", exact=True)
    expect(link).to_be_visible()
    expect(link).to_have_attribute("href", "https://live365.com/station/a35569")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    with page.expect_response(live365_url):
        page.get_by_role("button", name="Play", exact=True).click()
    expect(link).to_be_visible()
    page.close()


def old_time_radio(browser, base, offline_audio):
    page = browser.new_page(viewport={"width": 320, "height": 740}, is_mobile=True, has_touch=True)
    archive = "https://archive.org"
    headers = {"Access-Control-Allow-Origin": "*"}
    first_audio = f"{archive}/download/fixture-otr/Recordings/Z%20Episode%201%20%231.mp3"
    series = {"identifier": "fixture-otr", "title": "Fixture Radio Theatre"}
    restricted = {"identifier": "locked-otr", "title": "Restricted Theatre"}

    def search(route):
        params = parse_qs(urlsplit(route.request.url).query)
        assert 'collection:oldtimeradio' in params["q"][0] and '"Theatre"' in params["q"][0]
        docs = [restricted] if params["page"] == ["2"] else [series]
        route.fulfill(json={"response": {"numFound": 26, "docs": docs}}, headers=headers)

    files = [
        {"name": "A Episode 10.mp3", "title": "Third Broadcast", "track": "4", "source": "original"},
        {"name": "M 53-08-21_002 Second.mp3", "title": "Second Broadcast", "track": "2", "source": "original"},
        {"name": "First_64kb.mp3", "original": "Recordings/Z Episode 1 #1.mp3", "source": "derivative"},
        {"name": "Recordings/Z Episode 1 #1.mp3", "title": "First Broadcast", "track": "3", "source": "original", "length": "20.0"},
        {"name": "A 1973-01-01 Revival.mp3", "title": "Revival", "track": "1", "source": "original"},
        {"name": "Private.mp3", "private": "true"},
        {"name": "Notes.pdf"},
    ]
    page.route(f"{archive}/advancedsearch.php?*", search)
    page.route(f"{archive}/metadata/fixture-otr", lambda route: route.fulfill(
        json={"metadata": {"title": series["title"]}, "files": files}, headers=headers
    ))
    page.route(f"{archive}/metadata/locked-otr", lambda route: route.fulfill(
        json={"metadata": {"title": restricted["title"], "access-restricted-item": "true"}, "files": files}, headers=headers
    ))
    page.route(f"{archive}/download/fixture-otr/**", lambda route: route.fulfill(
        body=audio_fixture(), content_type="audio/wav", headers=headers
    ))

    page.goto(base, wait_until="domcontentloaded")
    page.get_by_role("link", name="OTR, Old Time Radio", exact=True).click()
    expect(page.get_by_role("link", name="OTR, Old Time Radio", exact=True)).to_have_attribute("data-icon", "gramophone")
    expect(page.get_by_role("heading", name="Old Time Radio", exact=True)).to_be_visible()
    page.wait_for_function("document.querySelector('.otr-hero img').naturalWidth > 0")
    expect(page.get_by_role("button", name="Dragnet Crime · OTRR", exact=True)).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")

    page.get_by_role("searchbox", name="Search the radio archive").fill("Theatre")
    expect(page.get_by_role("button", name=series["title"], exact=True)).to_be_visible()
    load_more = page.get_by_role("button", name="Load more", exact=True)
    load_more.focus()
    load_more.press("Enter")
    expect(page.get_by_role("button", name=restricted["title"], exact=True)).to_be_focused()
    page.get_by_role("button", name=f"Add {series['title']} to favorites", exact=True).click()
    expect(page.get_by_role("button", name=f"Remove {series['title']} from favorites", exact=True)).to_be_focused()
    page.get_by_role("button", name=series["title"], exact=True).click()
    expect(page.get_by_role("heading", name="4 recordings", exact=True)).to_be_visible()
    expect(page.get_by_role("link", name="Archive item")).to_have_attribute("href", f"{archive}/details/fixture-otr")
    show = prompt_at(page.get_by_role("link", name=f"Ask ChatGPT about {series['title']}", exact=True))
    assert "Summarise this Old Time Radio programme" in show and f"Archive listing: {archive}/details/fixture-otr" in show
    episode = prompt_at(page.get_by_role("link", name="Ask ChatGPT about Second Broadcast", exact=True))
    assert 'Programme: "Fixture Radio Theatre"' in episode and 'Episode: "Second Broadcast"' in episode
    assert 'Episode number: 2' in episode and 'Air date from catalogue: "1953-08-21"' in episode
    assert "short synopsis of this specific episode" in episode

    search_in_item = page.get_by_role("searchbox", name="Search within this item")
    search_in_item.fill("First")
    expect(page.get_by_role("heading", name="1 recording", exact=True)).to_be_visible()
    page.get_by_role("button", name="Clear search").click()
    first = page.get_by_role("button", name="Play First Broadcast", exact=True)
    expect(page.locator(".playable-result").first).to_contain_text("First Broadcast")
    expect(page.locator(".result-detail").nth(0)).to_contain_text("Episode 1")
    expect(page.locator(".result-detail").nth(1)).to_contain_text("Episode 2")
    expect(page.locator(".result-detail").nth(2)).to_contain_text("Episode 10")
    expect(page.locator(".playable-result").last).to_contain_text("Revival")
    page.get_by_role("button", name="Add First Broadcast to favorites", exact=True).click()
    first.click()
    expect(page.locator("#audio")).to_have_attribute("src", first_audio)
    expect(page.get_by_role("button", name="Pause First Broadcast", exact=True)).to_be_visible()
    expect(page.get_by_role("slider", name="Seek")).to_be_visible()
    page.wait_for_function("document.getElementById('audio').currentTime > 0")
    page.get_by_role("button", name="Next", exact=True).click()
    expect(page.locator("#track-title")).to_have_text("Second Broadcast")
    page.get_by_role("button", name="Download First Broadcast", exact=True).click()
    expect(page.get_by_role("button", name="Remove download of First Broadcast", exact=True)).to_be_visible()
    page.get_by_role("button", name="Download Second Broadcast", exact=True).click()
    page.get_by_role("button", name="Remove download of Second Broadcast", exact=True).click()
    expect(page.get_by_role("button", name="Download Second Broadcast", exact=True)).to_be_visible()

    layout_button(page, "Tile view").click()
    expect(page.locator(".result-list")).to_have_css("display", "grid")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.get_by_role("button", name="Back to Old Time Radio").click()
    expect(page.get_by_role("searchbox", name="Search the radio archive")).to_have_value("Theatre")
    page.get_by_role("button", name=restricted["title"], exact=True).click()
    expect(page.get_by_text("The Internet Archive restricts access to this item.")).to_be_visible()
    expect(page.locator(".playable-result")).to_have_count(0)
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    page.context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    expect(layout_button(page, "Tile view")).to_have_attribute("aria-pressed", "true")
    page.get_by_role("button", name="Back to Old Time Radio").click()
    page.get_by_role("button", name="Favorites", exact=True).click()
    expect(page.get_by_role("heading", name="Series", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name=f"Remove {series['title']} from favorites", exact=True)).to_be_visible()
    expect(page.get_by_role("heading", name="Recordings", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Play First Broadcast", exact=True)).to_be_visible()
    page.get_by_role("button", name="Downloads", exact=True).click()
    page.get_by_role("button", name="Play First Broadcast", exact=True).click()
    expect(page.locator("#audio")).to_have_attribute("src", re.compile(r"/downloaded/"))
    if offline_audio:
        page.wait_for_function("document.getElementById('audio').currentTime > 0")
    page.get_by_role("link", name="Settings", exact=True).filter(visible=True).click()
    page.get_by_role("button", name="Delete all downloads", exact=True).click()
    confirm = page.get_by_role("dialog", name="Delete all downloads?")
    confirm.get_by_role("button", name="Delete all downloads", exact=True).click()
    expect(page.get_by_text("0 episodes saved for offline listening", exact=True)).to_be_visible()
    assert page.evaluate("caches.open('antenna-web-downloads-v1').then(cache => cache.keys()).then(keys => keys.length)") == 0
    page.get_by_role("link", name="OTR, Old Time Radio", exact=True).click()
    expect(page.get_by_text("Downloaded radio episodes will appear here.", exact=True)).to_be_visible()
    page.close()


def signals_timeline(browser, base, root):
    page = browser.new_page(viewport={"width": 1720, "height": 980})
    page.clock.set_fixed_time(datetime(2026, 12, 11, 12, tzinfo=timezone.utc))
    feeds = [
        {"title": "North Wire", "url": "https://signals.example/north.xml", "kind": "feed"},
        {"title": "South Wire", "url": "https://signals.example/south.xml", "kind": "feed"},
        {"title": "Unavailable", "url": "https://signals.example/unavailable.xml", "kind": "feed"},
    ]
    saved = json.dumps({"follows": feeds, "settings": {"signalDays": 30}})
    page.add_init_script(f"if (!localStorage.getItem('antenna-library-v1')) localStorage.setItem('antenna-library-v1', {json.dumps(saved)});")
    north = """<rss version="2.0"><channel><title>North Wire</title>
    <item><title>Undated dispatch</title><guid>undated</guid><description>Undated story.</description></item>
    <item><title>Older illustrated story</title><guid>older</guid><pubDate>Tue, 01 Dec 2026 12:00:00 GMT</pubDate>
    <link>https://signals.example/articles/story/</link><description><![CDATA[
    <p>Before the illustration.</p><figure><img data-src="diagram.png" alt="A map of the route" onerror="window.untrustedFeedRan = true"><figcaption>Route caption.</figcaption></figure>
    <img src="/track.png" width="1" height="1"><script>window.untrustedFeedRan = true</script><p>After the illustration.</p>
    ]]></description></item></channel></rss>"""
    south = """<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>South Wire</title>
    <item><title>Newest dispatch</title><guid>new</guid><pubDate>Wed, 02 Dec 2026 12:00:00 GMT</pubDate>
    <link>https://signals.example/newest?X-Amz-Signature=fixture-only</link>
    <media:group><media:content medium="image" url="https://signals.example/cover.png"/></media:group>
    <description><![CDATA[<p>Cover artwork supplied separately.</p><img src="inline.png" alt="Inline artwork">]]></description></item>
    <item><title>Duplicate of the older story</title><guid>duplicate</guid><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate>
    <link>https://signals.example/articles/story/</link><description>Same story.</description></item>
    </channel></rss>"""
    atom = """<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://signals.example/magazine/">
    <title>Atom News</title><entry><id>entry</id><title>Weekly issue</title><link href="one/"/>
    <content type="html" xml:base="images/">&lt;img src="poster.png" alt="Issue cover"&gt;</content>
    </entry></feed>"""
    cors = {"Access-Control-Allow-Origin": "*"}
    page.route(feeds[0]["url"], lambda route: route.fulfill(body=north, content_type="application/xml", headers=cors))
    page.route(feeds[1]["url"], lambda route: route.fulfill(body=south, content_type="application/xml", headers=cors))
    page.route(feeds[2]["url"], lambda route: route.fulfill(status=503, headers=cors))
    page.route("https://signals.example/atom.xml", lambda route: route.fulfill(body=atom, content_type="application/atom+xml", headers=cors))
    page.route("https://signals.example/**/*.png", lambda route: route.fulfill(path=root / "assets/icon-192.png", content_type="image/png"))
    relay_requests = []

    def relay_feed(route):
        relay_requests.extend(parse_qs(urlsplit(route.request.url).query)["rss_url"])
        route.fulfill(json={"status": "ok", "feed": {"title": "Unavailable"}, "items": [
            {"title": "Story from the relay", "guid": "relay", "pubDate": "2026-12-03T12:00:00Z",
             "link": "https://signals.example/articles/relay/", "description": ("🌙" * 330) + "Outside the excerpt"},
        ]}, headers=cors)

    page.route("https://api.rss2json.com/v1/api.json?*", relay_feed)
    page.goto(f"{base}#signals", wait_until="domcontentloaded")
    expect(page.get_by_role("button", name="All feeds", exact=True)).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_role("status").get_by_text("1 feed couldn’t load.")).to_be_visible()
    assert not relay_requests
    stories = page.locator(".timeline-list .result-title")
    expect(stories).to_have_text(["Newest dispatch", "Older illustrated story", "Undated dispatch"])
    page.get_by_role("searchbox", name="Search articles", exact=True).fill("South Wire")
    expect(stories).to_have_text(["Newest dispatch"])
    page.get_by_role("button", name="Clear search").click()
    expect(stories).to_have_count(3)
    signed = prompt_at(page.get_by_role("link", name="Ask ChatGPT about Newest dispatch", exact=True))
    assert "Article URL:" not in signed and "fixture-only" not in signed

    ask = page.get_by_role("link", name="Ask ChatGPT about Older illustrated story", exact=True)
    prompt = prompt_at(ask)
    assert 'Article title: "Older illustrated story"' in prompt
    assert "Article URL: https://signals.example/articles/story/" in prompt
    assert "summarise" in prompt and "opinion" in prompt and "further reading" in prompt
    assert 'RSS excerpt: "Before the illustration. Route caption. After the illustration."' in prompt
    assert "base your summary on the RSS excerpt" in prompt
    assert "window.untrustedFeedRan" not in prompt and "<img" not in prompt
    undated = prompt_at(page.get_by_role("link", name="Ask ChatGPT about Undated dispatch", exact=True))
    assert 'RSS excerpt: "Undated story."' in undated and "Article URL:" not in undated

    page.locator(".result-main").filter(has_text="Older illustrated story").click()
    expect(page.get_by_role("heading", name="Older illustrated story")).to_be_focused()
    reader_ask = page.get_by_role("link", name="Ask ChatGPT", exact=True)
    expect(reader_ask).to_have_attribute("href", CHAT_CONVERSATION)
    expect(reader_ask).to_have_attribute("rel", "noopener noreferrer")
    assert prompt_at(reader_ask) == prompt
    expect(page.locator(".article-image img")).to_have_count(1)
    image = page.get_by_role("img", name="A map of the route")
    expect(image).to_have_attribute("src", "https://signals.example/articles/story/diagram.png")
    page.wait_for_function("document.querySelector('.article-image img').naturalWidth > 1")
    expect(page.locator(".article-text")).to_have_text(["Before the illustration.", "Route caption.\n\nAfter the illustration."])
    assert page.evaluate("""() => {
      const width = document.querySelector('.article').getBoundingClientRect().width;
      const workspace = document.querySelector('.workspace').getBoundingClientRect().width;
      return !window.untrustedFeedRan && width > workspace * 0.9 && document.documentElement.scrollWidth === innerWidth;
    }""")
    page.get_by_role("button", name="Back to all feeds").click()
    expect(page.locator(".result-main").filter(has_text="Older illustrated story")).to_be_focused()
    page.locator(".result-main").filter(has_text="Newest dispatch").click()
    images = page.locator(".article-image img")
    expect(images).to_have_count(2)
    expect(images.first).to_have_attribute("src", "https://signals.example/cover.png")
    expect(images.last).to_have_attribute("src", "https://signals.example/inline.png")
    expect(page.locator(".article-text")).to_have_text("Cover artwork supplied separately.")

    entry = page.evaluate("""async () => {
        const {loadFeed} = await import('./sources.js');
        const feed = await loadFeed({url:'https://signals.example/atom.xml'});
        return feed.items[0];
    }""")
    assert entry["link"] == "https://signals.example/magazine/one/"
    assert entry["images"] == [{"url": "https://signals.example/magazine/images/poster.png", "alt": "Issue cover", "offset": 0}]

    page.get_by_role("button", name="Back to all feeds").click()
    page.get_by_role("button", name="Following", exact=True).click()
    page.locator(".result-main").filter(has_text="Unavailable").click()
    page.get_by_role("button", name="Use relay for this feed").click()
    expect(page.get_by_text("Story from the relay", exact=True)).to_be_visible()
    relay_prompt = prompt_at(page.get_by_role("link", name="Ask ChatGPT about Story from the relay", exact=True))
    assert json.loads(relay_prompt.split("RSS excerpt: ")[1]) == "🌙" * 320 + "…"
    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_text("Story from the relay", exact=True)).to_be_visible()
    page.get_by_role("link", name="Signals", exact=True).click()
    expect(stories).to_have_text(["Story from the relay", "Newest dispatch", "Older illustrated story", "Undated dispatch"])
    assert relay_requests == [feeds[2]["url"], feeds[2]["url"]]
    expect(page.locator(".hero h2")).to_have_text("North Wire")
    page.get_by_role("button", name="Change featured item", exact=True).click()
    picker = page.get_by_role("dialog", name="Choose featured item")
    expect(picker.locator(".feature-option")).to_have_count(25)
    picker.locator(".feature-option").filter(has_text="South Wire").click()
    expect(page.locator(".hero h2")).to_have_text("South Wire")
    expect(page.locator(".hero").get_by_role("button", name="Open feed", exact=True)).to_be_visible()
    feed_prompt = prompt_at(page.locator(".hero").get_by_role("link", name="Ask ChatGPT about South Wire", exact=True))
    assert 'Feed: "South Wire"' in feed_prompt and 'Feed host: "signals.example"' in feed_prompt
    page.get_by_role("button", name="Following", exact=True).click()
    page.locator(".result-main").filter(has_text="North Wire").click()
    page.get_by_role("button", name="Unfollow", exact=True).click()
    page.get_by_role("button", name="Back to feeds", exact=True).click()
    page.get_by_role("button", name="All feeds", exact=True).click()
    expect(page.locator(".hero h2")).to_have_text("South Wire")
    page.close()


def result_pagination(browser, base):
    context = browser.new_context(viewport={"width": 1240, "height": 920})
    page = context.new_page()
    now = datetime(2026, 12, 11, 12, tzinfo=timezone.utc)
    page.clock.set_fixed_time(now)
    feed_url = "https://fixture.example/recent.xml"
    saved = {"follows": [{"title": "Test Daily", "url": feed_url, "kind": "feed"}]}
    page.add_init_script(f"if (!localStorage.getItem('antenna-library-v1')) localStorage.setItem('antenna-library-v1', {json.dumps(json.dumps(saved))});")
    cors = {"Access-Control-Allow-Origin": "*"}
    articles = []
    for i in range(1, 56):
        date = now - timedelta(hours=i if i <= 22 else i + 28)
        articles.append(f"<item><title>Dispatch {i:02}</title><guid>{i}</guid><pubDate>{format_datetime(date)}</pubDate></item>")
    articles.append(f"<item><title>Old edition</title><guid>old</guid><pubDate>{format_datetime(now - timedelta(days=8))}</pubDate></item>")
    articles.append(f"<item><title>Archive edition</title><guid>archive</guid><pubDate>{format_datetime(now - timedelta(days=20))}</pubDate></item>")
    feed_calls = []

    def feed(route):
        feed_calls.append(route.request.url)
        route.fulfill(headers=cors, content_type="application/rss+xml", body=f"<rss version='2.0'><channel><title>Test Daily</title>{''.join(articles)}</channel></rss>")

    page.route(feed_url, feed)
    page.goto(f"{base}#signals", wait_until="domcontentloaded")
    rows = page.locator(".timeline-list .result-title")
    more = page.get_by_role("button", name="Load more", exact=True)
    expect(rows).to_have_count(25)
    assert len(feed_calls) == 1
    more.press("Enter")
    expect(rows).to_have_count(50)
    expect(page.locator(".result-main").filter(has_text="Dispatch 26")).to_be_focused()
    more.click()
    expect(rows).to_have_count(55)
    expect(more).to_have_count(0)
    assert len(feed_calls) == 1

    page.get_by_role("link", name="Settings", exact=True).click()
    history = page.get_by_role("spinbutton", name="Article history (days)")
    expect(history).to_have_value("7")
    history.fill("1")
    history.press("Tab")
    page.get_by_role("link", name="Signals", exact=True).click()
    expect(rows).to_have_count(22)
    expect(more).to_have_count(0)
    page.reload(wait_until="domcontentloaded")
    expect(rows).to_have_count(22)
    page.get_by_role("link", name="Settings", exact=True).click()
    expect(history).to_have_value("1")
    history.fill("14")
    history.press("Tab")
    page.get_by_role("link", name="Signals", exact=True).click()
    expect(rows).to_have_count(25)
    page.get_by_role("searchbox", name="Search articles", exact=True).fill("Old edition")
    expect(rows).to_have_text(["Old edition"])
    page.get_by_role("button", name="Clear search").click()
    expect(rows).to_have_count(25)
    calls_before_opening_feed = len(feed_calls)
    page.locator(".hero").get_by_role("button", name="Open feed", exact=True).click()
    detail_rows = page.locator(".result-list .result-title")
    expect(detail_rows).to_have_count(25)
    more.click()
    expect(detail_rows).to_have_count(50)
    assert len(feed_calls) == calls_before_opening_feed

    page.locator(".result-main").filter(has_text="Dispatch 01").click()
    settings = context.new_page()
    settings.goto(f"{base}#settings", wait_until="domcontentloaded")
    setting_in_other_tab = settings.get_by_role("spinbutton", name="Article history (days)")
    setting_in_other_tab.fill("30")
    setting_in_other_tab.press("Tab")
    page.wait_for_function("async () => (await (await import('./library.js?v=1')).readLibrary()).settings?.signalDays === 30")
    expect(page.get_by_role("heading", name="Dispatch 01")).to_be_visible()
    page.get_by_role("button", name="Back to feed", exact=True).click()
    expect(detail_rows).to_have_count(25)
    assert len(feed_calls) == calls_before_opening_feed + 1
    more.click()
    more.click()
    expect(detail_rows.last).to_have_text("Archive edition")
    settings.close()

    station_calls = []
    stations = [{"name": f"Pagefixture Radio {n:02}", "url": f"https://fixture.example/radio/{n}.mp3"} for n in range(62)]

    def station_search(route):
        params = parse_qs(urlsplit(route.request.url).query)
        if "name" not in params:
            route.fulfill(headers=cors, json=[])
            return
        assert params["name"] == ["Pagefixture"]
        offset = int(params["offset"][0])
        limit = int(params["limit"][0])
        station_calls.append(offset)
        route.fulfill(headers=cors, json=stations[offset:offset + limit])

    page.route("**/json/stations/search?*", station_search)
    page.get_by_role("link", name="Stations", exact=True).click()
    page.get_by_role("searchbox", name="Search stations or genres").fill("Pagefixture")
    expect(page.locator(".station-grid .card")).to_have_count(25)
    assert station_calls == [0]
    more.click()
    expect(page.locator(".station-grid .card")).to_have_count(50)
    assert station_calls == [0, 25]
    context.close()


def chipplayer(browser, base, offline_audio):
    page = browser.new_page(viewport={"width": 320, "height": 568}, is_mobile=True, has_touch=True)
    headers = {"Access-Control-Allow-Origin": "*"}
    source = "https://gifx.co/music/fixture/"
    rows = [
        {"song_id": "fixture1", "file": "Fixtures/Working Tune.mod", "href": source + "valid.mod"},
        {"song_id": "fixture2", "file": "Fixtures/Broken Tune.mod", "href": source + "broken.mod"},
        {"song_id": "fixture3", "file": "Fixtures/MIDI Tune.mid", "href": source + "midi.mid"},
        {"song_id": "fixture4", "file": "Fixtures/Another MIDI Tune.mid", "href": source + "another.mid"},
    ]
    page.route("https://chiptune.app/api/search?*", lambda route: route.fulfill(json={"items": rows}, headers=headers))
    page.route("https://chiptune.app/catalog/fixture/*.mod", lambda route: route.fulfill(status=404, headers=headers))
    page.route("https://chiptune.app/catalog/fixture/valid.mod", lambda route: route.fulfill(
        body=b"Invalid module contents", content_type="application/octet-stream", headers=headers))
    page.route(source + "broken.mod", lambda route: route.fulfill(status=404, headers=headers))
    held = []

    def module_request(route):
        held.append(route)
        if len(held) > 1:
            route.fulfill(body=module_fixture(), content_type="application/octet-stream", headers=headers)

    page.route(source + "valid.mod", module_request)
    page.route("https://icecast.walmradio.com:8443/classic", lambda route: route.fulfill(body=audio_fixture(), content_type="audio/wav"))
    page.goto(base, wait_until="domcontentloaded")
    expect(page.locator("iframe")).to_have_count(0)
    page.get_by_role("button", name="Play station", exact=True).click()
    page.wait_for_function("document.getElementById('audio').currentTime > 0")

    tab = page.get_by_role("link", name="Chipplayer", exact=True)
    tab.click()
    expect(tab).to_have_attribute("aria-current", "page")
    expect(tab).to_have_attribute("data-icon", "controller")
    expect(page.get_by_role("heading", name="Chipplayer", exact=True)).to_be_visible()
    expect(page.get_by_role("heading", name="Favourite tracks", exact=True)).to_be_visible()
    expect(page.get_by_text("Star a track to find it here.")).to_be_visible()
    expect(page.locator(".result-list .result-title")).to_have_count(0)
    page.wait_for_function("document.querySelector('.chip-hero img').naturalWidth > 0")
    expect(page.get_by_role("link", name="chiptune.app", exact=True)).to_have_attribute("href", "https://chiptune.app/")
    expect(page.locator(".player")).to_be_visible()
    expect(page.locator("#play-pause")).to_have_accessible_name("Pause")
    expect(page.locator("#track-title")).to_have_text("Classic Vinyl HD")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    expect(page.locator("iframe")).to_have_count(0)
    page.get_by_role("searchbox", name="Search tracks, game titles or artists").fill("Tune")
    expect(page.get_by_role("link", name="Open MIDI Tune on chiptune.app", exact=True)).to_have_attribute("href", "https://chiptune.app/?play=fixture3")
    expect(page.get_by_role("button", name="Play MIDI Tune", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Download MIDI Tune", exact=True)).to_be_visible()
    for title in ("MIDI Tune", "Another MIDI Tune", "Working Tune"):
        page.get_by_role("button", name=f"Add {title} to favorites", exact=True).click()
        expect(page.get_by_role("button", name=f"Remove {title} from favorites", exact=True)).to_have_attribute("aria-pressed", "true")
    page.get_by_role("button", name="Play Broken Tune", exact=True).click()
    expect(page.locator("#toast")).to_have_text("This tune couldn’t play. Try its link on chiptune.app.")
    expect(page.locator("#play-pause")).to_have_accessible_name("Pause")
    expect(page.locator("#track-title")).to_have_text("Classic Vinyl HD")

    with page.expect_request(source + "valid.mod"):
        page.get_by_role("button", name="Play Working Tune", exact=True).click()
    expect(page.get_by_role("button", name="Cancel loading Working Tune", exact=True)).to_be_visible()
    expect(page.locator("#track-title")).to_have_text("Classic Vinyl HD")
    assert not page.locator("#audio").evaluate("(audio) => audio.paused")
    held[0].fulfill(body=module_fixture(), content_type="application/octet-stream", headers=headers)
    expect(page.locator("#track-title")).to_have_text("Working Tune")
    expect(page.locator("#audio")).to_have_attribute("src", re.compile(r"^blob:"))
    page.wait_for_function("document.querySelector('audio').currentTime > 0")
    expect(page.get_by_role("slider", name="Seek")).to_be_visible()
    wav_size = page.locator("#audio").evaluate("async (audio) => (await (await fetch(audio.src)).blob()).size")
    page.get_by_role("button", name="Download Broken Tune", exact=True).click()
    expect(page.locator("#toast")).to_have_text("Couldn’t save this track for offline listening.")
    with page.expect_request(source + "valid.mod"):
        page.get_by_role("button", name="Download Working Tune", exact=True).click()
    expect(page.get_by_role("button", name="Remove download of Working Tune", exact=True)).to_be_visible()
    expect(page.locator("#play-pause")).to_have_accessible_name("Pause")
    saved = page.evaluate("""async () => {
      const cache = await caches.open('antenna-web-downloads-v1');
      const record = JSON.parse(localStorage.getItem('antenna-offline-library-v1')).items[0];
      const blob = await (await cache.match('./downloaded/chip%3Afixture1')).blob();
      const bytes = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
      return {format:record.format, recordedSize:record.size, type:blob.type, size:blob.size, sync:[...bytes]};
    }""")
    assert saved["format"] == "mp3" and saved["type"] == "audio/mpeg"
    assert saved["recordedSize"] == saved["size"] < wav_size * 0.11
    assert saved["sync"][0] == 255 and saved["sync"][1] & 224 == 224
    layout_button(page, "Tile view").click()
    expect(page.locator(".result-list").first).to_have_css("display", "grid")
    page.get_by_role("link", name="Stations", exact=True).click()
    expect(page.locator("#track-title")).to_have_text("Working Tune")
    expect(page.locator("#play-pause")).to_have_accessible_name("Pause")
    page.locator("#play-pause").click()
    expect(page.locator("#play-pause")).to_have_accessible_name("Play")
    page.get_by_role("link", name="Favorites", exact=True).click()
    expect(page.get_by_text("Working Tune", exact=True).filter(visible=True)).to_have_count(1)  # Footer only
    page.get_by_role("link", name="Chipplayer", exact=True).click()
    expect(page.get_by_role("heading", name="Favourite tracks", exact=True)).to_be_visible()
    expect(page.locator(".result-list .result-title")).to_have_text(["Working Tune", "Another MIDI Tune", "MIDI Tune"])
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    page.context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    expect(page.locator(".result-list .result-title")).to_have_text(["Working Tune", "Another MIDI Tune", "MIDI Tune"])
    page.get_by_role("button", name="Favorites", exact=True).click()
    expect(page.get_by_role("button", name="Play Working Tune", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Play Another MIDI Tune", exact=True)).to_be_visible()
    page.get_by_role("button", name="Remove MIDI Tune from favorites", exact=True).click()
    expect(page.get_by_role("button", name="Play MIDI Tune", exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name="Play Another MIDI Tune", exact=True)).to_be_visible()
    page.get_by_role("searchbox", name="Search favorite games and tracks").fill("Working")
    expect(page.get_by_role("button", name="Play Another MIDI Tune", exact=True)).to_have_count(0)
    page.get_by_role("button", name="Downloads", exact=True).click()
    page.get_by_role("button", name="Play Working Tune", exact=True).click()
    expect(page.locator("#audio")).to_have_attribute("src", re.compile(r"/downloaded/"))
    if offline_audio:
        page.wait_for_function("document.getElementById('audio').currentTime > 0")
        slider = page.get_by_role("slider", name="Seek")
        slider.evaluate("input => { input.value = 4; input.dispatchEvent(new Event('input')); }")
        page.wait_for_function("document.getElementById('audio').currentTime >= 4")
    assert len(held) == 2
    page.get_by_role("button", name="Remove download of Working Tune", exact=True).click()
    expect(page.get_by_text("Download a track to listen offline.")).to_be_visible()
    assert page.evaluate("caches.open('antenna-web-downloads-v1').then(cache => cache.keys()).then(keys => keys.length)") == 0
    page.get_by_role("button", name="Favorites", exact=True).click()
    expect(page.locator(".result-list").get_by_role("button", name=re.compile(r"^(?:Play|Pause) Working Tune$"))).to_be_visible()
    page.get_by_role("link", name="History", exact=True).click()
    expect(page.locator(".result-title").first).to_have_text("Working Tune")
    expect(page.locator(".result-detail").first).to_contain_text("Chiptune")
    page.close()


def chip_midi(browser, base, offline_audio):
    page = browser.new_page()
    cors = {"Access-Control-Allow-Origin": "*"}
    address = "https://chiptune.app/catalog/Fixtures/Fixture%20MIDI.mid"
    drums = "https://chiptune.app/catalog/Fixtures/Fixture%20percussion.mid"
    page.route("https://chiptune.app/api/search?*", lambda route: route.fulfill(headers=cors,
        json={"items": [{"file": "Fixtures/Fixture MIDI.mid", "song_id": "smf-test", "href": address},
                        {"file": "Fixtures/Fixture percussion.mid", "song_id": "smf-drums", "href": drums}]}))
    config = json.dumps({"songId": "smf-test", "songPath": "Fixtures/Fixture MIDI.mid", "songUrl": address})
    page.route("https://chiptune.app/?play=smf-test", lambda route: route.fulfill(headers=cors, content_type="text/html",
        body=f"<script>window.__chipConfig = {config};</script>"))
    page.route(address, lambda route: route.fulfill(body=midi_fixture(), content_type="audio/midi", headers=cors))
    page.route(drums, lambda route: route.fulfill(body=midi_fixture(percussion=True), content_type="audio/midi", headers=cors))
    page.goto(base + "#chipplayer", wait_until="domcontentloaded")
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    assert not page.evaluate("caches.has('antenna-web-soundfonts-v1')")
    page.get_by_role("searchbox", name="Search tracks, game titles or artists").fill("Fixture MIDI")
    page.get_by_role("button", name="Play Fixture MIDI", exact=True).click()
    expect(page.locator("#track-title")).to_have_text("Fixture MIDI", timeout=15000)
    page.wait_for_function("document.querySelector('audio').currentTime > 0")
    duration = page.locator("#audio").evaluate("audio => audio.duration")
    assert 2.24 < duration < 2.26
    audio = page.locator("#audio")
    read_samples = """async (audio) => {
      const bytes = await (await fetch(audio.src)).arrayBuffer();
      return Array.from(new Int16Array(bytes, 44, 8192));
    }"""
    piano = audio.evaluate(read_samples)
    assert 1000 < max(map(abs, piano)) < 32767
    page.get_by_role("button", name="Play Fixture percussion", exact=True).click()
    expect(page.locator("#track-title")).to_have_text("Fixture percussion")
    page.wait_for_function("document.querySelector('audio').currentTime > 0")
    percussion = audio.evaluate(read_samples)
    assert max(map(abs, percussion)) > 1000 and percussion != piano
    assert page.evaluate("caches.has('antenna-web-soundfonts-v1')")

    page.evaluate("""async () => {
      const {updateLibrary} = await import('./library.js?v=1');
      await updateLibrary(library => ({...library, favorites:[{id:'chip:smf-test', title:'Fixture MIDI',
        detail:'Fixtures · MID', kind:'chip', url:'', engine:null, link:'https://chiptune.app/?play=smf-test'}]}));
    }""")
    page.reload(wait_until="domcontentloaded")
    page.get_by_role("button", name="Favorites", exact=True).click()
    expect(page.get_by_role("button", name="Play Fixture MIDI", exact=True)).to_be_visible()
    with page.expect_request("https://chiptune.app/?play=smf-test"):
        page.get_by_role("button", name="Download Fixture MIDI", exact=True).click()
    expect(page.get_by_role("button", name="Remove download of Fixture MIDI", exact=True)).to_be_visible(timeout=15000)
    assert page.evaluate("""async () => {
      const file = await caches.match('./downloaded/chip%3Asmf-test');
      return file.headers.get('Content-Type') === 'audio/mpeg' && (await file.blob()).size < 50000;
    }""")

    page.context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.get_by_role("button", name="Downloads", exact=True).click()
    page.get_by_role("button", name="Play Fixture MIDI", exact=True).click()
    expect(page.locator("#audio")).to_have_attribute("src", re.compile(r"/downloaded/"))
    if offline_audio:
        page.wait_for_function("document.querySelector('audio').currentTime > 0")
    page.close()


def chip_full_download(browser, base):
    context = browser.new_context()
    page = context.new_page()
    source = "https://chiptune.app/catalog/Fixtures/Long%20MIDI.mid"
    cors = {"Access-Control-Allow-Origin": "*"}
    available = False

    def source_response(route):
        if available:
            route.fulfill(body=midi_fixture(long=True), content_type="audio/midi", headers=cors)
        else:
            route.fulfill(status=503, headers=cors)

    page.route(source, source_response)
    page.route("https://gifx.co/music/Fixtures/Long%20MIDI.mid", source_response)
    page.goto(base + "#chipplayer", wait_until="domcontentloaded")
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    page.evaluate("""async source => {
        const id = 'chip:long-fixture';
        const old = await fetch('./_test_audio.wav');
        const cache = await caches.open('antenna-web-downloads-v1');
        await cache.put('./downloaded/' + encodeURIComponent(id), old);
        const item = {id, url:source, kind:'chip', engine:'midi', title:'Long MIDI', detail:'Fixtures · MID',
            format:'wav', limited:true, link:'https://chiptune.app/?play=long-fixture'};
        localStorage.setItem('antenna-offline-library-v1', JSON.stringify({items:[item]}));
    }""", source)
    page.reload(wait_until="domcontentloaded")
    downloads = page.get_by_role("button", name="Downloads", exact=True)
    downloads.click()
    replace = page.get_by_role("button", name="Download full track for Long MIDI", exact=True)
    replace.click()
    expect(page.locator("#toast")).to_have_text("Couldn’t save this track for offline listening.")
    expect(page.get_by_text("Saved preview", exact=False)).to_be_visible()
    expect(replace).to_be_focused()
    assert page.evaluate("""async () => (await caches.match('./downloaded/chip%3Along-fixture')).headers.get('content-type')""") == "audio/wav"

    available = True
    replace.click()
    expect(replace).to_have_count(0, timeout=90000)
    expect(page.locator("#toast")).to_have_text("Track saved for offline listening")
    expect(page.get_by_role("button", name="Remove download of Long MIDI", exact=True)).to_be_focused()
    saved = page.evaluate("JSON.parse(localStorage.getItem('antenna-offline-library-v1')).items[0]")
    assert saved["format"] == "mp3" and not saved.get("limited")

    context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    downloads.click()
    page.get_by_role("button", name="Play Long MIDI", exact=True).click()
    page.wait_for_function("document.querySelector('audio').duration > 370")
    page.get_by_role("slider", name="Seek").evaluate("input => { input.value = 368; input.dispatchEvent(new Event('input')); }")
    page.wait_for_function("document.querySelector('audio').currentTime > 368")
    context.close()


def chip_sid_length(browser, base):
    page = browser.new_page()
    path = "High Voltage SID Collection/DEMOS/0-9/Fixture.sid"
    source = "https://chiptune.app/catalog/High%20Voltage%20SID%20Collection/DEMOS/0-9/Fixture.sid"
    catalogue = "https://hvsc.c64.org/download/C64Music/DOCUMENTS/Songlengths.md5"
    cors = {"Access-Control-Allow-Origin": "*"}
    page.route(source, lambda route: route.fulfill(body=sid_fixture(), headers=cors, content_type="application/octet-stream"))
    page.route("https://chiptune.app/api/hvsc?*", lambda route: route.fulfill(status=404, headers=cors))
    page.route(catalogue, lambda route: route.fulfill(headers=cors, content_type="text/plain",
        body="[Database]\r\n; /DEMOS/0-9/Fixture.sid\r\n11111111222222223333333344444444=0:02.500\r\n"))
    page.goto(base, wait_until="domcontentloaded")
    decoded = page.evaluate("""async ({url, cataloguePath}) => {
        const {decodeChip} = await import('./chiptunes.js');
        const {audio, estimated} = await decodeChip({engine:'sid', url, cataloguePath}, null, 'mp3');
        const player = new Audio(URL.createObjectURL(audio));
        await new Promise((resolve, reject) => {
            player.onloadedmetadata = resolve;
            player.onerror = reject;
        });
        return {duration:player.duration, estimated:Boolean(estimated)};
    }""", {"url": source, "cataloguePath": path})
    assert 2.49 < decoded["duration"] < 2.6 and not decoded["estimated"]
    assert page.evaluate("""async url => Boolean(await caches.match(url, {cacheName:'antenna-web-sid-lengths-v1'}))""", catalogue)
    page.close()


def chip_game_search(browser, base):
    page = browser.new_page()
    cors = {"Access-Control-Allow-Origin": "*"}
    game = "Game Mods/Starlight Harbor (Arcade, 1993)"
    original = "https://gifx.co/music/fixture/port-dawn.mod"
    browser_audio = "https://chiptune.app/catalog/fixture/port-dawn.mod"

    def search(route):
        query = parse_qs(urlsplit(route.request.url).query)
        assert query == {"query": ["starlight harbor"], "limit": ["25"]}
        route.fulfill(headers=cors, json={"items": [
            {"file": game + "/Starlight Harbor.mod", "song_id": "starlight", "href": original},
        ]})

    def browse(route):
        assert parse_qs(urlsplit(route.request.url).query) == {"path": [game]}
        route.fulfill(headers=cors, json=[
            {"path": game + "/Port Dawn.mod", "songId": "portdawn", "type": "file", "href": original},
            *({"path": f"{game}/Harbour {i:02}.mod", "songId": f"harbour{i:02}", "type": "file", "href": original}
              for i in range(1, 30)),
        ])

    page.route("https://chiptune.app/api/search?*", search)
    page.route("https://chiptune.app/api/browse?*", browse)
    page.route(browser_audio, lambda route: route.fulfill(body=module_fixture(),
                                                          content_type="application/octet-stream", headers=cors))
    page.route(original, lambda route: route.abort())
    page.goto(base + "#chipplayer", wait_until="domcontentloaded")
    searchbox = page.get_by_role("searchbox", name="Search tracks, game titles or artists")
    searchbox.fill("Starlight: Harbor")
    expect(page.get_by_role("button", name="Play Port Dawn", exact=True)).to_be_visible()
    page.get_by_role("button", name="Play Port Dawn", exact=True).click()
    page.wait_for_function("document.querySelector('audio').currentTime > 0")
    page.get_by_role("button", name="Add Port Dawn to favorites", exact=True).click()
    track = page.locator(".chip-result").filter(has=page.get_by_role("button", name="Pause Port Dawn", exact=True))
    prompt = prompt_at(track.get_by_role("link", name="Ask ChatGPT about Port Dawn", exact=True))
    assert 'Game: "Starlight Harbor (Arcade, 1993)"' in prompt and "Recommend three similar tracks" in prompt
    game_title = track.get_by_role("button", name="Starlight Harbor (Arcade, 1993)", exact=True)
    game_title.click()
    expect(page.get_by_role("heading", name="Starlight Harbor (Arcade, 1993)", exact=True)).to_be_visible()
    game_prompt = prompt_at(page.get_by_role("link", name="Ask ChatGPT about Starlight Harbor (Arcade, 1993)", exact=True))
    assert 'Game soundtrack: "Starlight Harbor (Arcade, 1993)"' in game_prompt
    expect(page.locator("#play-pause")).to_have_accessible_name("Pause")
    expect(page.locator(".chip-result")).to_have_count(25)
    page.get_by_role("button", name="Load more", exact=True).click()
    expect(page.locator(".chip-result")).to_have_count(30)
    game_search = page.get_by_role("searchbox", name="Search tracks in this game")
    game_search.fill("Harbour 29")
    expect(page.locator(".chip-result .result-title")).to_have_text(["Harbour 29"])
    star = page.get_by_role("button", name="Add Starlight Harbor (Arcade, 1993) game to favorites", exact=True)
    star.click()
    expect(page.get_by_role("button", name="Remove Starlight Harbor (Arcade, 1993) game from favorites", exact=True)).to_have_attribute("aria-pressed", "true")
    page.get_by_role("button", name="Back to Chipplayer", exact=True).click()
    expect(searchbox).to_have_value("Starlight: Harbor")
    expect(game_title).to_be_focused()
    page.evaluate("history.forward()")
    expect(page.get_by_role("heading", name="Starlight Harbor (Arcade, 1993)", exact=True)).to_be_visible()
    page.evaluate("history.back()")
    expect(searchbox).to_have_value("Starlight: Harbor")
    layout_button(page, "Tile view").click()
    expect(game_title).to_be_visible()
    page.reload(wait_until="domcontentloaded")
    page.get_by_role("button", name="Favorites", exact=True).click()
    page.get_by_role("searchbox", name="Search favorite games and tracks").fill("Starlight Harbor")
    expect(page.get_by_role("heading", name="Favourite games", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Play Port Dawn", exact=True)).to_be_visible()
    page.get_by_role("button", name="Starlight Harbor (Arcade, 1993) Game Mods", exact=True).click()
    expect(page.get_by_role("button", name="Back to favorites", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Play Port Dawn", exact=True)).to_be_visible()
    page.get_by_role("button", name="Remove Starlight Harbor (Arcade, 1993) game from favorites", exact=True).click()
    page.get_by_role("button", name="Back to favorites", exact=True).click()
    expect(page.get_by_role("heading", name="Favourite games", exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name="Play Port Dawn", exact=True)).to_be_visible()
    page.close()

    page = browser.new_page()
    live_requests = []

    def unavailable_search(route):
        query = parse_qs(urlsplit(route.request.url).query)
        if query.get("query") == ["chrono trigger"]:
            live_requests.append(query["limit"][0])
        route.fulfill(status=503 if len(live_requests) < 2 else 200, headers=cors,
                      json={"items": [{"file": "Restored.mod", "song_id": "restored", "href": original}]})

    page.route("https://chiptune.app/api/search?*", unavailable_search)
    page.route("https://chiptune.app/api/browse?*", lambda route: route.abort())
    page.goto(base + "#chipplayer", wait_until="domcontentloaded")
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    searchbox = page.get_by_role("searchbox", name="Search tracks, game titles or artists")
    searchbox.fill("Chrono Trigger")
    expect(page.get_by_text("Showing results from the saved catalogue.")).to_be_visible()
    expect(page.get_by_role("button", name="Play 01 Presentiment", exact=True)).to_be_visible()
    expect(page.locator(".result-list .result-title")).to_have_count(25)
    page.get_by_role("button", name="Load more", exact=True).click()
    expect(page.locator(".result-list .result-title")).to_have_count(50)
    assert live_requests == ["25"]
    page.get_by_role("button", name="Chrono Trigger Nintendo SNES", exact=True).click()
    expect(page.get_by_role("heading", name="Chrono Trigger", exact=True)).to_be_visible()
    expect(page.locator(".chip-result")).to_have_count(25)
    page.get_by_role("button", name="Load more", exact=True).click()
    expect(page.locator(".chip-result")).to_have_count(50)
    page.get_by_role("button", name="Back to Chipplayer", exact=True).click()
    searchbox.fill("Battle Pinball")
    expect(page.get_by_role("heading", name="Games", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Battle Pinball Nintendo SNES", exact=True)).to_be_visible()
    searchbox.fill("Time")
    expect(page.get_by_role("button", name="Time (Amiga, 1989) Game Mods", exact=True)).to_be_visible()
    expect(page.locator(".chip-result").first).to_be_visible()
    page.context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    searchbox.fill("Battle Pinball")
    page.get_by_role("button", name="Battle Pinball Nintendo SNES", exact=True).click()
    expect(page.get_by_role("heading", name="Battle Pinball", exact=True)).to_be_visible()
    expect(page.locator(".chip-result")).to_have_count(14)
    page.close()


def chip_wav_conversion(browser, base, offline_audio):
    context = browser.new_context(viewport={"width": 320, "height": 640})
    page = context.new_page()
    page.goto(base + "#chipplayer", wait_until="domcontentloaded")
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setparams((2, 2, 44100, 0, "NONE", "not compressed"))
        tone = [int(sin(tau * 440 * i / 44100) * 6000) for i in range(4410)]
        output.writeframes(b"".join(pack("<hh", sample, sample) for sample in tone) * 20)
    wav = buffer.getvalue()
    page.evaluate("""async (encoded) => {
      const cache = await caches.open('antenna-web-downloads-v1');
      const items = [];
      for (const [id, title, contents] of [
        ['chip:legacy', 'Legacy tune', Uint8Array.from(atob(encoded), char => char.charCodeAt(0))],
        ['chip:invalid', 'Invalid tune', new Uint8Array([1, 2, 3])],
      ]) {
        await cache.put(`./downloaded/${encodeURIComponent(id)}`, new Response(contents, {headers:{'Content-Type':'audio/wav'}}));
        items.push({id, title, kind:'chip', url:'https://gifx.co/music/fixture/valid.mod',
          engine:'xmp', detail:'Tracker music', link:'https://chiptune.app/', size:contents.length, limited:id === 'chip:legacy'});
      }
      localStorage.setItem('antenna-offline-library-v1', JSON.stringify({items, revision:'legacy-fixture'}));
    }""", b64encode(wav).decode())
    context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    downloads = page.get_by_role("button", name="Downloads", exact=True)
    downloads.click()
    if offline_audio:
        page.get_by_role("button", name="Play Legacy tune", exact=True).click()
        page.wait_for_function("document.querySelector('audio').currentTime > 0")
        current_source = page.locator("#audio").get_attribute("src")
    page.evaluate("""() => {
      window.conversionUpdates = [];
      new MutationObserver(() => {
        const meter = document.getElementById('chip-conversion-meter');
        if (!meter) return;
        const label = document.getElementById('chip-conversion-track').textContent;
        const description = document.getElementById(meter.getAttribute('aria-describedby'))?.textContent;
        window.conversionUpdates.push([label, meter.getAttribute('value'), description || meter.getAttribute('aria-valuetext')]);
      }).observe(document.getElementById('content'), {subtree:true, childList:true, attributes:true, attributeFilter:['value']});
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', (event) => {
            if (!event.isTrusted || !event.data.buffer) return;
            event.stopImmediatePropagation();
            window.deliverConvertedWav = () => this.dispatchEvent(new MessageEvent('message', {data:event.data}));
          });
        }
      };
    }""")
    page.get_by_role("button", name="Convert WAV downloads to MP3", exact=True).click()
    progress = page.get_by_role("progressbar", name="Track 1 of 2 · Legacy tune")
    page.wait_for_function("typeof window.deliverConvertedWav === 'function'")
    expect(progress).to_be_visible()
    expect(page.get_by_role("button", name="Converting WAV downloads…", exact=True)).to_be_disabled()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    percent = int(progress.get_attribute("value"))
    assert 0 < percent < 100
    expect(page.locator("#chip-conversion-amount")).to_have_text(f"{percent}%")
    page.get_by_role("link", name="Stations", exact=True).click()
    expect(progress).to_have_count(0)
    page.get_by_role("link", name="Chipplayer", exact=True).click()
    downloads.click()
    expect(progress).to_have_attribute("value", str(percent))
    page.evaluate("window.deliverConvertedWav()")
    expect(page.locator("#toast")).to_have_text("1 track converted to MP3. 1 WAV couldn’t be converted.")
    expect(page.get_by_role("progressbar")).to_have_count(0)
    updates = page.evaluate("window.conversionUpdates")
    percentages = [int(value) for label, value, _ in updates if label.startswith("Track 1 of 2") and value is not None]
    assert percentages == sorted(percentages) and len(set(percentages)) > 2 and percentages[-1] == 100
    assert ["Track 1 of 2 · Legacy tune", "100", "Saving MP3…"] in updates
    assert ["Track 2 of 2 · Invalid tune", None, "Preparing WAV…"] in updates
    if offline_audio:
        expect(page.locator("#audio")).to_have_attribute("src", current_source)
    records = page.evaluate("""async () => {
      const library = JSON.parse(localStorage.getItem('antenna-offline-library-v1'));
      const cache = await caches.open('antenna-web-downloads-v1');
      return Promise.all(library.items.map(async ({id, size, limited, format}) => {
        const file = await (await cache.match(`./downloaded/${encodeURIComponent(id)}`)).blob();
        return {size, limited, format, type:file.type, bytes:file.size,
          original:format ? [] : Array.from(new Uint8Array(await file.arrayBuffer()))};
      }));
    }""")
    converted, invalid = records
    assert converted["format"] == "mp3" and converted["type"] == "audio/mpeg" and converted["limited"]
    assert converted["size"] == converted["bytes"] < len(wav) * 0.11
    assert invalid["type"] == "audio/wav" and invalid["original"] == [1, 2, 3]
    page.reload(wait_until="domcontentloaded")
    downloads.click()
    page.get_by_role("button", name="Play Legacy tune", exact=True).click()
    # Saved previews are loaded as a stable blob while a full download may replace the cached MP3.
    expect(page.locator("#audio")).to_have_attribute("src", re.compile(r"^blob:"))
    if offline_audio:
        page.wait_for_function("document.querySelector('audio').currentTime > 0")
        assert 2 <= page.locator("#audio").evaluate("audio => audio.duration") < 2.1
    context.close()


def copy_links(browser, base):
    context = browser.new_context(permissions=["clipboard-read", "clipboard-write"])
    page = context.new_page()
    station_url = "https://icecast.walmradio.com:8443/classic"
    page.route(station_url, lambda route: route.fulfill(
        body=audio_fixture(), content_type="audio/wav", headers={"Access-Control-Allow-Origin": "*"}
    ))
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Classic Vinyl HD")).to_be_visible()
    expect(page.get_by_role("button", name="Cast Antenna", include_hidden=True)).to_have_count(0)
    page.locator(".hero").get_by_role("button", name="Copy link to Classic Vinyl HD").click()
    expect(page.get_by_role("status").filter(has_text="Link copied")).to_be_visible()
    copied = urlsplit(page.evaluate("navigator.clipboard.readText()"))
    assert copied.netloc == "kingbonj.github.io" and copied.fragment == "stations"
    assert parse_qs(copied.query)["station"] == [station_url]

    page.get_by_role("button", name="Play station").click()
    page.wait_for_function("document.getElementById('audio').currentTime > 0")
    page.get_by_role("button", name="Mute", exact=True).click()
    assert page.locator("#audio").evaluate("(audio) => audio.muted")
    page.get_by_role("button", name="Unmute", exact=True).click()
    assert page.locator("#audio").evaluate("(audio) => !audio.muted && audio.volume > 0")
    assert page.evaluate("!document.getElementById('audio').paused")
    page.evaluate("navigator.clipboard.writeText('')")
    page.get_by_role("button", name="Copy link to current audio").click()
    assert urlsplit(page.evaluate("navigator.clipboard.readText()")) == copied
    context.close()


def chat_conversation(browser, base):
    address = CHAT_CONVERSATION
    context = browser.new_context(permissions=["clipboard-read", "clipboard-write"])
    context.route("https://chatgpt.com/**", lambda route: route.fulfill(body="ChatGPT handoff", content_type="text/html"))
    page = context.new_page()
    page.goto(base, wait_until="domcontentloaded")
    ask = page.locator(".hero").get_by_role("link", name="Ask ChatGPT about Classic Vinyl HD", exact=True)
    field = page.get_by_role("textbox", name="ChatGPT conversation URL")
    save = page.get_by_role("button", name="Save conversation")
    ask.click()
    expect(field).to_be_focused()
    assert len(context.pages) == 1
    field.fill("https://chatgpt.com/share/public-snapshot")
    save.click()
    assert not field.evaluate("field => field.validity.valid")
    field.fill(address + "?q=unrelated#section")
    save.click()
    expect(field).to_have_value(address)
    page.reload(wait_until="domcontentloaded")
    expect(field).to_have_value(address)
    page.get_by_role("link", name="Stations", exact=True).click()
    expect(ask).to_have_attribute("href", address)
    with context.expect_page() as opened:
        ask.click()
    chat = opened.value
    expect(chat.locator("body")).to_have_text("ChatGPT handoff")
    assert chat.url == address
    chat.close()
    expect(page.get_by_text("Prompt copied. Paste it into your ChatGPT conversation.")).to_be_visible()
    assert 'Station: "Classic Vinyl HD"' in page.evaluate("navigator.clipboard.readText()")

    page.get_by_role("link", name="Podcasts", exact=True).click()
    with context.expect_page() as opened:
        page.locator(".hero").get_by_role("link", name=re.compile("^Ask ChatGPT about ")).click()
    expect(opened.value.locator("body")).to_have_text("ChatGPT handoff")
    assert opened.value.url == address
    opened.value.close()
    assert "overview of this podcast" in page.evaluate("navigator.clipboard.readText()")
    page.get_by_role("link", name="Stations", exact=True).click()

    page.evaluate("""() => {
        navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
    }""")
    ask.click()
    dialog = page.get_by_role("dialog", name="Copy prompt for ChatGPT")
    expect(dialog.get_by_role("textbox", name="Prompt to copy")).to_have_value(re.compile('Station: "Classic Vinyl HD"'))
    assert len(context.pages) == 1
    with context.expect_page() as opened:
        dialog.get_by_role("link", name="Open conversation").click()
    expect(opened.value.locator("body")).to_have_text("ChatGPT handoff")
    assert opened.value.url == address
    opened.value.close()
    dialog.get_by_role("button", name="Cancel", exact=True).click()
    page.get_by_role("link", name="Settings", exact=True).click()
    field.fill("")
    save.click()
    page.get_by_role("link", name="Stations", exact=True).click()
    expect(ask).to_have_attribute("target", "_self")
    ask.click()
    expect(field).to_be_focused()
    assert len(context.pages) == 1
    context.close()


def featured_items(browser, base):
    context = browser.new_context()
    page = context.new_page()
    page.goto(base, wait_until="domcontentloaded")
    featured = page.locator(".hero h2")
    expect(featured).to_have_text("Classic Vinyl HD")
    other = context.new_page()
    other.goto(base, wait_until="domcontentloaded")
    expect(other.locator(".hero h2")).to_have_text("Classic Vinyl HD")
    page.get_by_role("button", name="Change featured item", exact=True).click()
    picker = page.get_by_role("dialog", name="Choose featured item")
    picker.get_by_role("searchbox", name="Search available items").fill("KEXP")
    picker.locator(".feature-option").filter(has_text="KEXP").first.click()
    expect(featured).to_contain_text("KEXP")
    expect(page.get_by_role("button", name="Change featured item", exact=True)).to_be_focused()
    other.locator("#volume").evaluate("input => { input.value = '0.3'; input.dispatchEvent(new Event('input')); }")
    expect(other.locator(".hero h2")).to_contain_text("KEXP")
    other.close()

    page.get_by_role("link", name="Chipplayer", exact=True).click()
    expect(featured).to_have_text("Chrono Trigger")
    page.get_by_role("button", name="Change featured item", exact=True).click()
    picker.locator(".feature-option").filter(has_text="Castlevania").click()
    expect(featured).to_have_text("Castlevania")
    page.get_by_role("button", name="Favorites", exact=True).click()
    expect(featured).to_have_text("Your favourite games and tracks")
    page.reload(wait_until="domcontentloaded")
    expect(featured).to_have_text("Castlevania")
    page.get_by_role("button", name="Change featured item", exact=True).click()
    picker.get_by_role("button", name="Use default", exact=True).click()
    expect(featured).to_have_text("Chrono Trigger")

    for label in ("Stations", "Favorites", "OTR, Old Time Radio", "Podcasts", "Signals", "Settings"):
        page.get_by_role("link", name=label, exact=True).click()
        page.wait_for_function("document.querySelector('.hero img')?.naturalWidth > 0")
        if label == "Stations":
            expect(featured).to_contain_text("KEXP")
    context.close()


def featured_artwork(browser, base, root):
    context = browser.new_context(viewport={"width": 390, "height": 820}, is_mobile=True, has_touch=True)
    page = context.new_page()
    artwork_requests = []
    page.on("request", lambda request: artwork_requests.append(urlsplit(request.url).path)
            if "/assets/featured/" in request.url else None)
    page.goto(base, wait_until="domcontentloaded")
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    manifest = page.evaluate("""async () => (await import('./artwork.js?v=1')).bannerArtwork""")
    generated = [entry for entry in manifest if entry["src"].startswith("./assets/featured/")]
    assert len({entry["id"] for entry in generated}) >= 20
    assert all((root / entry["src"]).is_file() and (root / entry["preview"]).is_file() for entry in generated)
    stations = json.loads((root / "data/stations.json").read_text())
    suggested_art = {station.get("suggestedArtwork") for station in stations if station.get("suggested")}
    suggested_previews = {urlsplit(urljoin(base, entry["preview"])).path for entry in generated if entry["id"] in suggested_art}
    assert set(artwork_requests) <= suggested_previews, artwork_requests

    art = page.locator(".hero-background")
    featured = page.locator(".hero h2")
    opener = page.get_by_role("button", name="Change banner artwork", exact=True)
    picker = page.get_by_role("dialog", name="Choose banner artwork")
    search = picker.get_by_role("searchbox", name="Search artwork")
    opener.click()
    expect(picker.locator(".artwork-option")).to_have_count(25)
    picker.get_by_role("button", name="Load more", exact=True).click()
    expect(picker.locator(".artwork-option")).to_have_count(len(manifest) + 1)
    search.fill("shortwave")
    choice = picker.get_by_role("button", name="Shortwave", exact=True)
    expect(choice.locator("img")).to_have_attribute("src", "./assets/featured/shortwave-dial-preview.webp")
    assert not any(path.endswith("/shortwave-dial.webp") for path in artwork_requests)
    choice.click()
    expect(art).to_have_attribute("src", "./assets/featured/shortwave-dial.webp")
    page.wait_for_function("document.querySelector('.hero-background').naturalWidth > 500")
    expect(opener).to_be_focused()
    expect(featured).to_have_text("Classic Vinyl HD")

    page.get_by_role("button", name="Change featured item", exact=True).click()
    featured_picker = page.get_by_role("dialog", name="Choose featured item")
    featured_picker.get_by_role("searchbox").fill("KEXP")
    featured_picker.locator(".feature-option").filter(has_text="KEXP").first.click()
    expect(featured).to_contain_text("KEXP")
    expect(art).to_have_attribute("src", "./assets/featured/shortwave-dial.webp")

    page.get_by_role("link", name="Chipplayer", exact=True).click()
    expect(art).to_have_attribute("src", "./assets/chip-featured.webp")
    opener.click()
    picker.press("Escape")
    expect(opener).to_be_focused()
    opener.click()
    page.go_back()
    expect(picker).to_have_count(0)
    expect(page.locator("#content")).to_be_focused()
    expect(art).to_have_attribute("src", "./assets/featured/shortwave-dial.webp")
    context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    expect(featured).to_contain_text("KEXP")
    page.wait_for_function("document.querySelector('.hero-background').naturalWidth > 500")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    opener.click()
    search.fill("shortwave")
    expect(choice).to_have_attribute("aria-pressed", "true")
    search.fill("")
    picker.get_by_role("button", name="Default artwork", exact=True).click()
    expect(art).to_have_attribute("src", "./assets/jazz.webp")
    expect(featured).to_contain_text("KEXP")
    context.close()

    uncontrolled = browser.new_context(service_workers="block")
    page = uncontrolled.new_page()
    page.goto(base, wait_until="domcontentloaded")
    page.get_by_role("button", name="Change banner artwork", exact=True).click()
    page.get_by_role("searchbox", name="Search artwork").fill("shortwave")
    page.get_by_role("button", name="Shortwave", exact=True).click()
    page.wait_for_function("""async () => {
        const cache = await caches.open('antenna-web-featured-artwork-v1');
        return Boolean(await cache.match('./assets/featured/shortwave-dial.webp'));
    }""")
    uncontrolled.close()


def featured_catalogue_search(browser, base):
    context = browser.new_context()
    page = context.new_page()
    cors = {"Access-Control-Allow-Origin": "*"}
    page.route("**/json/stations/search?*", lambda route: route.fulfill(headers=cors, json=[
        {"name": "Remote Station", "url": "https://fixture.example/station.mp3"},
    ]))
    page.route("https://itunes.apple.com/search?*", lambda route: route.fulfill(headers=cors, json={"results": [
        {"collectionName": "Remote Podcast", "feedUrl": "https://fixture.example/podcast.xml"},
    ]}))
    page.route("https://chiptune.app/api/search?*", lambda route: route.fulfill(headers=cors, json={"items": [
        {"song_id": "remote123", "file": "Fixture/Remote Tune.mod", "href": "https://gifx.co/music/Remote%20Tune.mod"},
    ]}))

    def archive(route):
        number = parse_qs(urlsplit(route.request.url).query)["page"][0]
        route.fulfill(headers=cors, json={"response": {"numFound": 26, "docs": [
            {"identifier": f"remote-series-{number}", "title": f"Remote Dragnet {number}"},
        ]}})

    page.route("https://archive.org/advancedsearch.php?*", archive)
    page.route("https://raw.githubusercontent.com/feedrule/indexer/output/topic/remote-publisher/feeds.opml", lambda route:
        route.fulfill(headers=cors, content_type="text/xml", body='''<opml version="2.0"><body>
            <outline title="Remote Publisher" xmlUrl="https://fixture.example/publisher.xml"/>
        </body></opml>'''))
    page.goto(base, wait_until="domcontentloaded")
    picker = page.get_by_role("dialog", name="Choose featured item")
    search = picker.get_by_role("searchbox", name="Search available items")
    change = page.get_by_role("button", name="Change featured item", exact=True)
    featured = page.locator(".hero h2")

    def choose(label):
        option = picker.locator(".feature-option").filter(has_text=label)
        option.click()
        expect(featured).to_have_text(label)

    for tab, term in [("Stations", "Remote Station"), ("Podcasts", "Remote Podcast"), ("Chipplayer", "Remote Tune")]:
        page.get_by_role("link", name=tab, exact=True).click()
        expect(page.locator("main").get_by_text(term, exact=True)).to_have_count(0)
        change.click()
        search.fill(term)
        choose(term)

    page.get_by_role("link", name="OTR, Old Time Radio", exact=True).click()
    change.click()
    search.fill("Dragnet")
    expect(picker.locator(".feature-option").filter(has_text="Remote Dragnet 1")).to_be_visible()
    picker.get_by_role("button", name="Load more", exact=True).click()
    expect(picker.locator(".feature-option").filter(has_text="Remote Dragnet 2")).to_be_focused()
    choose("Remote Dragnet 2")

    page.get_by_role("link", name="Signals", exact=True).click()
    page.get_by_role("button", name="Discover feeds", exact=True).click()
    context.set_offline(True)
    change.click()
    search.fill("101 Cookbooks")
    expect(picker.get_by_role("status")).to_have_text("You’re offline. Showing local matches.")
    choose("101 Cookbooks")
    context.set_offline(False)
    change.click()
    search.fill("Remote Publisher")
    choose("Remote Publisher")
    page.reload(wait_until="domcontentloaded")
    page.get_by_role("button", name="Discover feeds", exact=True).click()
    expect(featured).to_have_text("Remote Publisher")
    context.close()


def desktop_notifications(browser, base):
    context = browser.new_context(permissions=["notifications"])
    page = context.new_page()
    page.goto(f"{base}#settings", wait_until="domcontentloaded")
    expect(page.get_by_role("button", name="Install app", exact=True)).to_be_visible()
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    enabled = page.get_by_role("checkbox", name="Desktop notifications", exact=False)
    test = page.get_by_role("button", name="Send test notification", exact=True)
    expect(test).to_be_disabled()
    enabled.check()
    test.click()
    expect(page.get_by_text("Test notification sent.", exact=True)).to_be_visible()
    assert page.evaluate("""async () => {
        const worker = await navigator.serviceWorker.ready;
        const notices = await worker.getNotifications({tag:'test-notification'});
        const sent = notices.some((notice) => notice.title === 'Antenna');
        notices.forEach((notice) => notice.close());
        return sent;
    }""")
    page.route("https://icecast.walmradio.com:8443/classic", lambda route:
        route.fulfill(body=audio_fixture(), content_type="audio/wav"))
    page.route("https://icecast.walmradio.com:8443/status-json.xsl", lambda route: route.fulfill(
        headers={"Access-Control-Allow-Origin": "*"}, json={"icestats": {"source": {
            "listenurl": "https://icecast.walmradio.com:8443/classic", "title": "A live radio song", "artist": "Radio artist",
        }}}
    ))
    page.get_by_role("link", name="Stations", exact=True).click()
    page.get_by_role("button", name="Play station", exact=True).click()
    page.wait_for_function("""async () => {
        const worker = await navigator.serviceWorker.ready;
        const notices = await worker.getNotifications({tag:'now-playing'});
        return notices.some(({title, body}) => title === 'A live radio song' && body.includes('Radio artist') && body.includes('Classic Vinyl HD'));
    }""")
    page.get_by_role("link", name="Settings", exact=True).click()
    enabled.uncheck()
    expect(test).to_be_disabled()
    context.close()

    desktop = browser.new_page()
    desktop.add_init_script("window.antennaDesktop = {notify: async () => true};")
    desktop.goto(f"{base}#settings", wait_until="domcontentloaded")
    expect(desktop.get_by_role("heading", name="Settings", exact=True)).to_be_visible()
    expect(desktop.locator("#install")).to_be_hidden()
    desktop.close()


def playback_history(browser, base):
    context = browser.new_context(viewport={"width": 320, "height": 720}, is_mobile=True, has_touch=True)
    page = context.new_page()
    page.clock.install()
    legacy = {"recent": [{"kind": "radio", "id": "legacy-station", "url": "https://fixture.example/legacy.mp3", "title": "Legacy station"}]}
    page.add_init_script(f"""if (!localStorage.getItem('antenna-library-v1')) {{
        localStorage.setItem('antenna-library-v1', {json.dumps(json.dumps(legacy))});
        localStorage.setItem('antenna-desktop-notifications', 'on');
    }}
    window.trackNotices = [];
    window.antennaDesktop = {{notify: async (detail) => {{ window.trackNotices.push(detail); return true; }}}};
    """)
    cors = {"Access-Control-Allow-Origin": "*"}
    podcast = "https://fixture.example/history.xml"
    root_station = "https://icecast.walmradio.com:8443"
    feed = "<rss version='2.0'><channel><title>History Podcast</title>" + "".join(
        f"<item><title>{title}</title><guid>{index}</guid><description>Notes for {title}.</description>"
        f"<enclosure url='https://fixture.example/history-{index}.wav?token=fixture-only' type='audio/wav'/></item>"
        for index, title in enumerate(("Episode One", "Episode Two", "Broken episode"))
    ) + "</channel></rss>"
    page.route(podcast, lambda route: route.fulfill(headers=cors, content_type="application/rss+xml", body=feed))
    for suffix in ("history-0.wav", "history-1.wav"):
        page.route(f"https://fixture.example/{suffix}?*", lambda route:
            route.fulfill(headers=cors, body=audio_fixture(), content_type="audio/wav"))
    page.route("https://fixture.example/history-2.wav?*", lambda route: route.fulfill(status=404, headers=cors))
    page.route(f"{root_station}/classic", lambda route: route.fulfill(body=audio_fixture(), content_type="audio/wav"))
    radio_title = ["Song One"]
    page.route(f"{root_station}/status-json.xsl", lambda route: route.fulfill(headers=cors, json={"icestats": {"source": [
        {"listenurl": f"{root_station}/other", "title": "Wrong station"},
        {"listenurl": f"http://{urlsplit(root_station).netloc}/classic", "title": radio_title[0], "artist": "Fixture Artist"},
    ]}}))

    page.goto(f"{base}?{urlencode({'feed': podcast})}#podcasts", wait_until="domcontentloaded")
    page.locator(".result-main").filter(has_text="Episode One").click()
    page.wait_for_function("trackNotices.length === 1")
    page.get_by_role("button", name="Next", exact=True).click()
    page.wait_for_function("trackNotices.length === 2")
    assert page.evaluate("trackNotices.map(({title}) => title)") == ["Episode One", "Episode Two"]
    assert "History Podcast" in page.evaluate("trackNotices[1].body")
    page.locator("#play-pause").click()
    page.locator("#play-pause").click()
    page.wait_for_function("!document.querySelector('audio').paused")
    page.locator(".result-main").filter(has_text="Broken episode").click()
    expect(page.locator("#track-detail")).to_have_text("Audio unavailable")
    assert page.evaluate("trackNotices.length") == 2

    history = page.get_by_role("link", name="History", exact=True)
    history.click()
    rows = page.locator(".result-list .result-title")
    expect(rows).to_have_text(["Episode Two", "Episode One", "Legacy station"])
    episode_prompt = prompt_at(page.get_by_role("link", name="Ask ChatGPT about Episode Two", exact=True))
    assert 'Show notes excerpt: "Notes for Episode Two."' in episode_prompt and "fixture-only" not in episode_prompt
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.locator(".result-main").filter(has_text="Episode One").click()
    page.wait_for_function("trackNotices.length === 3 && Number.isFinite(document.querySelector('audio').duration)")
    page.evaluate("""() => { const audio = document.querySelector('audio'); audio.currentTime = audio.duration - 0.05; }""")
    page.wait_for_function("document.querySelector('audio').ended")
    page.locator("#play-pause").click()
    page.wait_for_function("trackNotices.length === 4")
    page.get_by_role("link", name="Stations", exact=True).click()
    page.get_by_role("button", name="Play station", exact=True).click()
    page.wait_for_function("trackNotices.at(-1)?.title === 'Song One'")
    radio_title[0] = "Song Two"
    page.clock.fast_forward(31000)
    page.wait_for_function("trackNotices.at(-1)?.title === 'Song Two'")
    assert page.evaluate("trackNotices.map(({title}) => title)") == ["Episode One", "Episode Two", "Episode One", "Episode One", "Song One", "Song Two"]
    assert "Fixture Artist" in page.evaluate("trackNotices.at(-1).body")
    now_playing = prompt_at(page.get_by_role("link", name="Ask ChatGPT about current audio", exact=True))
    assert 'Song: "Song Two"' in now_playing and 'Artist: "Fixture Artist"' in now_playing
    assert "Recommend three similar tracks" in now_playing
    history.click()
    expect(rows).to_have_text(["Song Two", "Song One", "Episode One", "Episode One", "Episode Two", "Episode One", "Legacy station"])
    previous = prompt_at(page.get_by_role("link", name="Ask ChatGPT about Song One", exact=True))
    assert 'Song: "Song One"' in previous and 'Artist: "Fixture Artist"' in previous
    page.get_by_role("button", name="Clear history", exact=True).click()
    page.get_by_role("dialog", name="Clear playback history?").get_by_role("button", name="Clear history", exact=True).click()
    expect(page.get_by_text("Tracks and episodes you play will appear here.")).to_be_visible()
    page.reload(wait_until="domcontentloaded")
    expect(rows).to_have_count(0)
    expect(page.get_by_role("button", name="Clear history", exact=True)).to_be_disabled()
    page.get_by_role("link", name="Stations", exact=True).click()
    expect(page.get_by_role("heading", name="Recently played", exact=True)).to_have_count(0)
    context.close()


def icy_metadata(browser, base):
    page = browser.new_page()
    page.goto(base, wait_until="domcontentloaded")
    result = page.evaluate("""async () => {
        const {radioSongReader} = await import('./radio-metadata.js?v=1');
        const calls = [];
        let emptyMount = false;
        const networkFetch = window.fetch.bind(window);
        window.fetch = async (url, options) => {
            if (new URL(url instanceof Request ? url.url : url, location.href).origin !== 'https://radio.example') {
                return networkFetch(url, options);
            }
            calls.push([String(url), options.headers?.['Icy-MetaData']]);
            if (String(url).endsWith('status-json.xsl')) return emptyMount ?
                Response.json({icestats:{source:{listenurl:'https://radio.example/live'}}}) : new Response(null, {status:404});
            const text = new TextEncoder().encode("StreamTitle='Artist - First Song';StreamUrl='';");
            const blocks = Math.ceil(text.length / 16);
            const metadata = new Uint8Array(blocks * 16);
            metadata.set(text);
            return new Response(new ReadableStream({start(controller) {
                controller.enqueue(new Uint8Array(8));
                controller.enqueue(Uint8Array.of(blocks));
                controller.enqueue(metadata.subarray(0, 3));
                controller.enqueue(metadata.subarray(3));
                controller.close();
            }}), {headers:{'icy-metaint':'8'}});
        };
        const read = radioSongReader('https://radio.example/live');
        const signal = new AbortController().signal;
        const first = await read(signal);
        const next = await read(signal);
        emptyMount = true;
        return {first, next, afterEmpty:await radioSongReader('https://radio.example/live')(signal), calls};
    }""")
    assert result == {
        "first": {"title": "Artist - First Song", "artist": ""},
        "next": {"title": "Artist - First Song", "artist": ""},
        "afterEmpty": {"title": "Artist - First Song", "artist": ""},
        "calls": [["https://radio.example/status-json.xsl", None], ["https://radio.example/live", "1"], ["https://radio.example/live", "1"],
                  ["https://radio.example/status-json.xsl", None], ["https://radio.example/live", "1"]],
    }
    page.close()


def rainwave_metadata(browser, base):
    page = browser.new_page()
    page.clock.install()
    channels = ["game", "ocremix", "covers", "chiptune", "all", "chill"]
    api = "https://rainwave.cc/api4/info"
    streams = [f"https://relay.rainwave.cc/{channel}.mp3" for channel in channels]
    calls = []
    title = ["Fixture Radio Song"]
    headers = {"Access-Control-Allow-Origin": "*"}
    page.add_init_script("""localStorage.setItem('antenna-desktop-notifications', 'on');
        window.trackNotices = [];
        window.antennaDesktop = {notify: async notice => { window.trackNotices.push(notice); return true; }};""")

    def now_playing(route):
        request = route.request
        assert request.method == "POST" and "cookie" not in request.headers
        sid = int(parse_qs(request.post_data)["sid"][0])
        calls.append(sid)
        route.fulfill(headers=headers, json={"sched_current": {"sid": sid, "songs": [
            {"title": title[0], "artists": [{"name": "First Artist"}, {"name": "Second Artist"}]}]}})

    page.route(api, now_playing)
    page.route(streams[0], lambda route: route.fulfill(body=audio_fixture(), content_type="audio/wav"))
    page.goto(f"{base}?{urlencode({'station': streams[0], 'name': 'Rainwave Game'})}#stations", wait_until="domcontentloaded")
    page.get_by_role("button", name="Play Rainwave Game").click()
    detail = page.locator("#track-detail")
    expect(detail).to_have_text("First Artist, Second Artist · Fixture Radio Song")
    page.get_by_role("button", name="Expand Now Playing").click()
    cover = page.get_by_role("dialog", name="Now playing")
    expect(cover.get_by_role("heading", name="Fixture Radio Song")).to_be_visible()
    expect(cover.get_by_text("First Artist, Second Artist · Rainwave Game")).to_be_visible()
    stream_details = cover.get_by_role("region", name="Stream details")
    expect(stream_details.get_by_text("112 kbps · Catalogue", exact=True)).to_be_visible()
    expect(stream_details.locator("code")).to_have_text(streams[0])
    page.evaluate("""Object.defineProperty(navigator, 'clipboard', {
        configurable:true, value:{writeText:async text => { window.copiedStream = text; }}
    })""")
    stream_details.get_by_role("button", name="Copy stream address").click()
    assert page.evaluate("window.copiedStream") == streams[0]
    title[0] = "Next Rainwave Song"
    page.clock.fast_forward(31000)
    expect(detail).to_have_text("First Artist, Second Artist · Next Rainwave Song")
    expect(cover.get_by_role("heading", name="Next Rainwave Song")).to_be_visible()
    cover.get_by_role("button", name="Collapse player").click()
    expect(cover).to_be_hidden()
    page.wait_for_function("window.trackNotices.some(({title}) => title === 'Next Rainwave Song')")
    page.get_by_role("link", name="History", exact=True).filter(visible=True).click()
    expect(page.locator(".result-title").first).to_have_text("Next Rainwave Song")
    page.locator("#play-pause").click()

    result = page.evaluate("""async (streams) => {
        const {radioSongReader} = await import('./radio-metadata.js?v=2');
        const {normalizeStation, stationStreams} = await import('./sources.js?v=11');
        const signal = new AbortController().signal;
        const songs = await Promise.all(streams.map((url) => radioSongReader(url)(signal)));
        const legacy = streams.map((url) => stationStreams({url:url.replace('.mp3', '.ogg')})[0]);
        const discovered = normalizeStation({name:'Rainwave Covers',url:'http://allrelays.rainwave.cc/covers.ogg'}).url;
        return {songs, legacy, discovered};
    }""", streams)
    assert len(result["songs"]) == 6 and all(song["title"] == title[0] for song in result["songs"])
    assert result["legacy"] == streams and result["discovered"] == streams[2]
    assert calls[:2] == [1, 1] and sorted(calls[2:]) == list(range(1, 7))

    page.unroute(api)
    page.route(api, lambda route: route.fulfill(status=503, headers=headers))
    page.route("https://relay.rainwave.cc/status-json.xsl", lambda route: route.fulfill(headers=headers, json={
        "icestats": {"source": {"listenurl": streams[0], "title": "Fallback title"}}}))
    assert page.evaluate("""async (stream) => {
        const {radioSongReader} = await import('./radio-metadata.js?v=2');
        return radioSongReader(stream)(new AbortController().signal);
    }""", streams[0]) == {"title": "Fallback title", "artist": ""}
    page.close()


def suggested_radio(browser, base, playback=False):
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    page = context.new_page()
    stream = "https://stream.nightride.fm/nightride.mp3"
    if playback:
        page.route(stream, lambda route: route.fulfill(body=audio_fixture(), content_type="audio/wav"))
        page.route("https://stream.nightride.fm/status-json.xsl", lambda route: route.fulfill(
            headers={"Access-Control-Allow-Origin": "*"}, json={"icestats": {"source": {
                "listenurl": "http://lissen.to:8000/nightride.mp3", "title": "An official station’s track",
                "audio_bitrate": 192000, "audio_info": "channels=2;samplerate=44100", "server_type": "audio/mpeg", "listeners": 0,
            }}}
        ))
    page.goto(base + "#stations", wait_until="domcontentloaded")
    suggested = page.get_by_role("region", name="Suggested stations", exact=True)
    rainwave = suggested.get_by_role("region", name="Rainwave", exact=True)
    nightride = suggested.get_by_role("region", name="Nightride FM", exact=True)
    expect(rainwave.locator(".card-copy strong")).to_have_text([
        "Rainwave Game", "Rainwave OC ReMix", "Rainwave Covers", "Rainwave Chiptunes", "Rainwave All", "Rainwave Chill",
    ])
    expect(nightride.locator(".card-copy strong")).to_have_text([
        "Nightride FM", "Chillsynth FM", "Datawave FM", "Spacesynth FM", "Darksynth", "Horrorsynth", "EBSM",
    ])
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    if playback:
        nightride.get_by_role("button", name=re.compile("^Play Nightride FM")).tap()
        expect(page.locator("#audio")).to_have_attribute("src", stream)
        expect(page.locator("#track-detail")).to_have_text("An official station’s track")
        page.get_by_role("button", name="Expand Now Playing").tap()
        cover = page.get_by_role("dialog", name="Now playing")
        details = cover.get_by_role("region", name="Stream details")
        expect(details.locator("code")).to_have_text(stream)
        for value in ["MP3", "192 kbps", "44.1 kHz", "Stereo", "0", "HTTPS"]:
            expect(details.get_by_text(value, exact=True)).to_be_visible()
        expect(details.get_by_text("320 kbps", exact=False)).to_have_count(0)
        expect(details.get_by_role("link", name="Station website")).to_have_attribute("href", "https://nightride.fm/")
        cover.get_by_role("button", name="Collapse player").tap()
        expect(cover).to_be_hidden()

    page.wait_for_function("navigator.serviceWorker.controller !== null")
    page.evaluate("""async () => {
        const {storeCatalogue} = await import('./updates.js?v=3');
        await storeCatalogue({
            stations:[{name:'Previous station catalogue',url:'https://fixture.example/radio.mp3'}],
            podcasts:[{title:'Previous podcast',url:'https://fixture.example/podcast.xml'}],
            feeds:[{title:'Previous feed',url:'https://fixture.example/feed.xml'}],
        });
    }""")
    context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    expect(rainwave.locator(".card")).to_have_count(6)
    expect(nightride.locator(".card")).to_have_count(7)
    page.get_by_role("searchbox").fill("Nightride")
    expect(page.get_by_role("button", name=re.compile("^Play Chillsynth FM"))).to_be_visible()
    expect(page.get_by_role("button", name=re.compile("^Play EBSM"))).to_be_visible()
    context.close()


def library_backup(browser, base):
    original = browser.new_context(accept_downloads=True)
    page = original.new_page()
    page.add_init_script(f"""localStorage.setItem('antenna-chatgpt-conversation', {json.dumps(CHAT_CONVERSATION)});
        localStorage.setItem('antenna-desktop-notifications', 'on');""")
    page.goto(base + "#favorites", wait_until="domcontentloaded")
    page.get_by_role("button", name="Add station", exact=True).click()
    page.get_by_label("Station name").fill("Custom Backup Radio")
    page.get_by_label("Stream URL").fill("https://fixture.example/custom-radio.mp3")
    page.get_by_role("button", name="Save and play", exact=True).click()
    expect(page.get_by_role("button", name="Save and play", exact=True)).to_have_count(0)
    page.wait_for_function("""async () => {
        const {readLibrary} = await import('./library.js?v=1');
        return (await readLibrary()).customStations?.[0].title === 'Custom Backup Radio';
    }""")
    page.evaluate("""async () => {
        const {updateLibrary} = await import('./library.js?v=1');
        await updateLibrary(current => ({...current,
            settings:{...current.settings,theme:'light',accent:'teal',volume:.4,relay:false,signalDays:14,
                navigation:{order:['signals','stations','favorites','podcasts','otr','chipplayer'],landing:'signals'},
                artwork:{'settings:banner':'midnight-aerial'},views:{stations:'list'},
                featured:{'stations:discover':{id:current.customStations[0].id,item:current.customStations[0]}}},
            follows:[{kind:'feed',title:'Custom News',url:'https://fixture.example/custom.xml',relay:true},
                {kind:'podcast',title:'Custom Podcast',url:'https://fixture.example/podcast.xml'}],
            favorites:[...current.favorites,{id:'fixture-otr',kind:'otr',title:'Restored Series',url:'https://archive.org/details/example'},
                {id:'chip-game:Nintendo SNES/Demo',kind:'chip-game',title:'Demo',
                    cataloguePath:'Nintendo SNES/Demo',link:'https://chiptune.app/browse/Nintendo%20SNES/Demo'}],
            saved:[{kind:'article',id:'bookmarked',title:'Saved backup article',link:'https://fixture.example/article',
                text:'OFFLINE-ARTICLE-CONTENT',images:[]}],
            downloads:[{id:'legacy-download',title:'OFFLINE-DOWNLOAD-METADATA'}],
            history:[{id:'history-backup',track:current.customStations[0],song:{title:'A recorded play',artist:'A radio artist'},playedAt:1700000000000}],
        }));
        const cache = await caches.open('antenna-web-downloads-v1');
        await cache.put('./downloaded/source-only', new Response('OFFLINE-AUDIO-BYTES'));
    }""")
    page.get_by_role("link", name="Settings", exact=True).filter(visible=True).click()
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    original.set_offline(True)
    with page.expect_download() as created:
        page.get_by_role("button", name="Download backup", exact=True).click()
    download = created.value
    assert download.suggested_filename == "antenna-backup.json"
    payload = download.path().read_bytes()
    document = json.loads(payload)
    assert len(payload) < 8192 and b"OFFLINE-" not in payload
    assert "downloads" not in document and "text" not in document["saved"][0]
    assert document["follows"][0]["relay"] and document["settings"]["notifications"]
    assert document["settings"]["chatConversation"] == CHAT_CONVERSATION
    original.close()

    destination = browser.new_context()
    target = destination.new_page()
    target.goto(base + "#settings", wait_until="domcontentloaded")
    target.wait_for_function("navigator.serviceWorker.controller !== null")
    target.evaluate("""async () => {
        const {updateLibrary} = await import('./library.js?v=1');
        await updateLibrary(current => ({...current, favorites:[{kind:'radio',id:'existing',title:'Existing radio',
            url:'https://fixture.example/existing.mp3'}, {kind:'radio',id:'https://fixture.example/custom-radio.mp3',
            title:'Custom Backup Radio',url:'https://fixture.example/old-radio.mp3'}]}));
        const cache = await caches.open('antenna-web-downloads-v1');
        await cache.put('./downloaded/retained', new Response('retained'));
        localStorage.setItem('antenna-offline-library-v1', JSON.stringify({items:[{id:'retained',title:'Existing download'}]}));
    }""")
    destination.set_offline(True)

    def select_backup(contents):
        restore = target.get_by_role("button", name="Restore from file", exact=True)
        with target.expect_file_chooser() as opened:
            restore.click()
        opened.value.set_files({"name":"antenna-backup.json", "mimeType":"application/json", "buffer":contents})

    select_backup(b'{"format":"antenna-config","version":100}')
    expect(target.get_by_text("This Antenna backup uses an unsupported version.", exact=True)).to_be_visible()
    select_backup(payload)
    confirmation = target.get_by_role("dialog", name="Restore Antenna backup?")
    confirmation.get_by_role("button", name="Cancel").click()
    expect(target.locator("html")).to_have_attribute("data-theme", "dark")
    for _ in range(2):
        select_backup(payload)
        confirmation.get_by_role("button", name="Restore backup").click()
        expect(confirmation).to_have_count(0)
        expect(target.get_by_text("Library and settings restored.", exact=True)).to_be_visible()
    expect(target.locator("html")).to_have_attribute("data-theme", "light")
    expect(target.locator("html")).to_have_attribute("data-accent", "teal")
    assert float(target.get_by_role("slider", name="Volume").input_value()) == 0.4
    expect(target.get_by_role("combobox", name="Landing page")).to_have_value("signals")
    expect(target.get_by_role("textbox", name="ChatGPT conversation URL")).to_have_value(CHAT_CONVERSATION)
    expect(target.get_by_label("Article history (days)")).to_have_value("14")
    assert target.evaluate("""async () => {
        const config = await (await import('./library.js?v=1')).readLibrary();
        const manifest = JSON.parse(localStorage.getItem('antenna-offline-library-v1'));
        const cache = await caches.open('antenna-web-downloads-v1');
        return config.favorites.length === 4 && config.follows.length === 2 && config.customStations.length === 1 &&
            config.history.length === 1 && config.saved.length === 1 && config.saved[0].bookmarkOnly &&
            config.settings.views.stations === 'list' && config.settings.notifications &&
            config.settings.artwork['settings:banner'] === 'midnight-aerial' &&
            config.settings.featured['stations:discover'].item.title === 'Custom Backup Radio' &&
            config.follows[0].relay && manifest.items.length === 1 && manifest.items[0].id === 'retained' &&
            (await cache.match('./downloaded/retained')).ok && !await cache.match('./downloaded/source-only');
    }""")
    target.reload(wait_until="domcontentloaded")
    expect(target.get_by_role("combobox", name="Landing page")).to_have_value("signals")
    target.get_by_role("link", name="Signals", exact=True).click()
    target.get_by_role("button", name="Following", exact=True).click()
    expect(target.get_by_role("button", name="Custom News Following", exact=True)).to_be_visible()
    target.get_by_role("button", name="Saved articles", exact=True).click()
    target.get_by_role("button", name=re.compile("^Saved backup article")).click()
    expect(target.get_by_role("link", name="Open publisher")).to_have_attribute("href", "https://fixture.example/article")
    target.get_by_role("link", name="Podcasts", exact=True).click()
    target.get_by_role("button", name="Subscriptions", exact=True).click()
    expect(target.get_by_role("button", name="Custom Podcast Subscribed", exact=True)).to_be_visible()
    target.get_by_role("link", name="Favorites", exact=True).click()
    expect(target.get_by_role("button", name=re.compile("^Play Custom Backup Radio"))).to_be_visible()
    expect(target.get_by_role("button", name=re.compile("^Play Existing radio"))).to_be_visible()
    target.get_by_role("link", name="Stations", exact=True).click()
    target.get_by_role("searchbox").fill("Custom Backup")
    expect(target.get_by_role("button", name=re.compile("^Play Custom Backup Radio"))).to_be_visible()
    destination.close()


def settings_updates(browser, root):
    with TemporaryDirectory() as temporary:
        checkout = Path(temporary) / root.name
        copytree(root, checkout, ignore=ignore_patterns(".git", "__pycache__"))
        handler = partial(QuietHandler, directory=temporary)
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            Thread(target=server.serve_forever, daemon=True).start()
            try:
                base = f"http://127.0.0.1:{server.server_port}/{root.name}/"
                check_settings_updates(browser, base, checkout)
            finally:
                server.shutdown()


def check_settings_updates(browser, base, checkout):
    context = browser.new_context(viewport={"width": 320, "height": 740}, is_mobile=True, has_touch=True)
    page = context.new_page()
    page.route("https://icecast.walmradio.com:8443/classic", lambda route: route.fulfill(
        body=audio_fixture(), content_type="audio/wav", headers={"Access-Control-Allow-Origin": "*"}
    ))
    page.goto(base, wait_until="domcontentloaded")
    page.get_by_role("button", name="Play station", exact=True).click()
    page.wait_for_function("document.getElementById('audio').currentTime > 0")
    page.get_by_role("link", name="Settings", exact=True).filter(visible=True).click()
    expect(page.get_by_role("heading", name="About Antenna", exact=True)).to_be_visible()
    expect(page.get_by_role("link", name="Source code", exact=True)).to_have_attribute("href", "https://github.com/kingbonj/antenna-web")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    expect(page.get_by_role("searchbox")).to_have_count(0)
    page.get_by_label("Gruvbox theme").select_option("light")
    page.get_by_label("Accent colour").select_option("teal")
    page.get_by_label("Use the RSS2JSON feed relay", exact=False).check()
    expect(page.locator("html")).to_have_attribute("data-accent", "teal")

    other_tab = context.new_page()
    other_tab.goto(base, wait_until="domcontentloaded")
    other_tab.get_by_role("button", name="Save featured station").click()
    expect(other_tab.get_by_role("button", name="Remove featured station from favorites")).to_be_visible()
    other_tab.close()

    app = page.get_by_role("button", name="Check for app updates", exact=True)
    library = page.get_by_role("button", name="Check for library updates", exact=True)
    catalogue_status = page.locator("#catalogue-update-status")
    counts = page.locator("#catalogue-counts")
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    app.click()
    expect(page.locator("#app-update-status")).to_have_text("Antenna is up to date.")
    library.click()
    expect(catalogue_status).to_have_text("The source library is up to date.")
    old_counts = counts.inner_text()

    stations_file = checkout / "data/stations.json"
    podcasts_file = checkout / "data/podcasts.json"
    stations = json.loads(stations_file.read_text())
    podcasts = podcasts_file.read_text()
    stations.append({"stationuuid": "settings-test", "name": "Updated Catalogue Radio", "url": "https://fixture.example/new-radio.mp3"})
    stations_file.write_text(json.dumps(stations))
    podcasts_file.write_text("{}")
    library.click()
    expect(catalogue_status).to_have_text("Couldn’t refresh the source library. Try again.")
    expect(counts).to_have_text(old_counts)
    podcasts_file.write_text(podcasts)
    library.click()
    expect(catalogue_status).to_have_text("The source library was updated.")
    new_counts = counts.inner_text()
    assert new_counts != old_counts
    assert page.evaluate("!document.getElementById('audio').paused")

    context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    expect(counts).to_have_text(new_counts)
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    expect(page.locator("html")).to_have_attribute("data-accent", "teal")
    expect(page.get_by_label("Use the RSS2JSON feed relay", exact=False)).to_be_checked()
    library.click()
    expect(catalogue_status).to_have_text("Can’t reach the app’s hosting address while offline.")
    page.get_by_role("link", name="Stations", exact=True).click()
    page.get_by_role("searchbox", name="Search stations or genres").fill("Updated Catalogue Radio")
    expect(page.get_by_role("button", name="Play Updated Catalogue Radio")).to_be_visible()
    page.get_by_role("link", name="Favorites", exact=True).click()
    expect(page.get_by_role("button", name="Play Classic Vinyl HD")).to_be_visible()
    context.set_offline(False)
    page.get_by_role("link", name="Settings", exact=True).filter(visible=True).click()

    running = context.new_page()
    running.goto(base + "#chipplayer", wait_until="domcontentloaded")
    running.wait_for_function("navigator.serviceWorker.controller !== null")
    old_worker = running.evaluate("new URL('./chip-worker.js?v=8', document.querySelector('script[type=module]').src).href")
    assert running.evaluate("async url => (await fetch(url)).ok", old_worker)
    index = checkout / "index.html"
    worker = checkout / "sw.js"
    html = index.read_text()
    original_entry = re.search(r"app\.js\?v=(\d+)", html)
    old_build = original_entry.group(1)
    new_build = str(int(old_build) + 1)
    old_path = original_entry.group(0)
    new_path = f"app.js?v={new_build}"
    changed_worker = re.sub(r'(const shell = cachePrefix \+ "v)(\d+)(")',
                            lambda match: match.group(1) + str(int(match.group(2)) + 1) + match.group(3), worker.read_text())
    index.write_text(html.replace(old_path, new_path))
    worker.write_text(changed_worker.replace(old_path, new_path))
    app.click()
    expect(page.locator("#app-update-status")).to_have_text(f"Build {new_build} is ready. Reload to start it.", timeout=30000)
    expect(page.get_by_text(f"Build {old_build} · Nebletech Industries", exact=True)).to_be_visible()
    context.set_offline(True)
    assert running.evaluate("async url => (await fetch(url)).ok", old_worker)
    context.set_offline(False)
    running.close()
    stations.append({"stationuuid": "settings-later-test", "name": "Later Catalogue Radio", "url": "https://fixture.example/later-radio.mp3"})
    stations_file.write_text(json.dumps(stations))
    library.click()
    expect(catalogue_status).to_have_text("The source library was updated.")
    latest_counts = counts.inner_text()
    assert latest_counts != new_counts
    # Reproduce an older HTML response still available at the origin after the update installs.
    index.write_text(html)
    page.get_by_role("button", name="Reload Antenna", exact=True).click()
    expect(page.get_by_text(f"Build {new_build} · Nebletech Industries", exact=True)).to_be_visible()
    expect(counts).to_have_text(latest_counts)
    context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=["chromium", "webkit"], default="chromium")
    parser.add_argument("--screenshots", type=Path)
    parser.add_argument("--core", action="store_true", help="Run the cross-browser app shell and offline library checks")
    parser.add_argument("--verify-offline-audio", action="store_true",
                        help="Require offline audio decoding in WebKit as well as Chromium")
    args = parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    root = Path(__file__).resolve().parent.parent
    handler = partial(QuietHandler, directory=root.parent)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}/{root.name}/"
        try:
            with sync_playwright() as playwright:
                launch_options = {"channel": "chromium"} if args.engine == "chromium" else {}
                browser = getattr(playwright, args.engine).launch(**launch_options)
                offline_audio = args.engine == "chromium" or args.verify_offline_audio
                run(browser, base, args.screenshots, offline_audio)
                mobile(browser, base, args.screenshots)
                if args.core:
                    programme_startup(browser, base)
                    library_and_offline_reader(browser, base)
                    library_backup(browser, base)
                    suggested_radio(browser, base)
                    chip_wav_conversion(browser, base, offline_audio)
                    browser.close()
                    print(f"{args.engine}: app shell, responsive layout, suggested radio, library migration, backup, offline recovery and WAV conversion passed")
                    return
                radio_discovery(browser, base)
                suggested_radio(browser, base, args.engine == "chromium")
                stream_recovery(browser, base)
                old_time_radio(browser, base, offline_audio)
                signals_timeline(browser, base, root)
                result_pagination(browser, base)
                chipplayer(browser, base, offline_audio)
                chip_midi(browser, base, offline_audio)
                if offline_audio:
                    chip_full_download(browser, base)
                    chip_sid_length(browser, base)
                chip_game_search(browser, base)
                chip_wav_conversion(browser, base, offline_audio)
                featured_items(browser, base)
                featured_artwork(browser, base, root)
                featured_catalogue_search(browser, base)
                if args.engine == "chromium":
                    programme_startup(browser, base)
                    library_and_offline_reader(browser, base)
                    chip_progressive_playback(browser, base)
                    navigation_preferences(browser, base)
                    stale_app_shell(browser, base)
                    copy_links(browser, base)
                    chat_conversation(browser, base)
                    settings_updates(browser, root)
                    desktop_notifications(browser, base)
                    playback_history(browser, base)
                    icy_metadata(browser, base)
                    rainwave_metadata(browser, base)
                    library_backup(browser, base)
                browser.close()
            print(f"{args.engine}: discovery, genre search, live audio, stream recovery, favorites, feeds, fullscreen, list and tile views and offline cache checks passed")
            print(f"{args.engine}: Old Time Radio search, numbered episodes, favorites, artwork and offline downloads passed")
            print(f"{args.engine}: Chipplayer browsing, artwork, favorites, playback, offline MP3 downloads and WAV conversion passed")
            if args.engine == "chromium":
                print("chromium: station and player clipboard checks passed")
                print("chromium: ChatGPT conversation preference, clipboard handoff and fallback passed")
                print("chromium: startup with stale HTML and reload from the updated cached shell passed")
                print("chromium: mouse, touch and keyboard tab reordering, saved landing page and shared links passed")
                print("chromium: settings preferences, offline catalogue, and independent library and app updates passed")
                print("chromium: native notification opt-in and desktop install control checks passed")
                print("chromium: track-change notifications, live radio metadata and playback history checks passed")
            if offline_audio:
                print(f"{args.engine}: offline audio playback and full-length Chipplayer preview replacement passed")
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
