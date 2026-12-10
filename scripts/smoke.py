"""Exercise browser playback, discovery and offline features on a local subpath."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import re
from threading import Thread
import wave

from playwright.sync_api import expect, sync_playwright


def audio_fixture():
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        output.writeframes(bytes(8000 * 2 * 20))
    return buffer.getvalue()


RSS = """<rss version="2.0"><channel><title>Test publisher</title><item>
<title>First fixture article</title><guid>one</guid>
<link>https://fixture.example/articles/one</link>
<description><![CDATA[<p>First paragraph.</p><p>Second paragraph.</p><script>never shown</script>]]></description>
</item></channel></rss>"""
PODCAST = """<rss version="2.0"><channel><title>Fixture podcast</title><item>
<title>Fixture episode</title><guid>episode</guid>
<link>https://fixture.example/episodes/one</link>
<enclosure url="https://fixture.example/episode.wav" type="audio/wav"/>
</item></channel></rss>"""
OPML = """<opml version="2.0"><body><outline text="Additional fixture feed"
xmlUrl="https://fixture.example/extra.xml" /></body></opml>"""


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


def run(browser, base, output, offline_audio):
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    fixtures = {
        "https://fixture.example/reader.xml": RSS,
        "https://fixture.example/podcast.xml": PODCAST,
        "https://itunes.apple.com/search": json.dumps({"results": [
            {"collectionName": "Fixture podcast", "artistName": "Fixture producer",
             "feedUrl": "https://fixture.example/podcast.xml"}
        ]}),
        "https://raw.githubusercontent.com/feedrule/indexer/output/topic/retro-gaming/feeds.opml": OPML,
    }
    context.add_init_script(f"""(() => {{
        const fixtureResponses = {json.dumps(fixtures)};
        const networkFetch = window.fetch.bind(window);
        window.fetch = (input, options) => {{
            const url = new URL(input instanceof Request ? input.url : input, location.href);
            const body = fixtureResponses[url.origin + url.pathname];
            if (body && navigator.onLine) return Promise.resolve(new Response(body));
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
    def audio_response(route):
        route.fulfill(body=audio_fixture(), content_type="audio/wav", headers=cors)

    page.route("https://icecast.walmradio.com:8443/classic", audio_response)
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
    page.get_by_role("button", name="Play station").click()
    expect(page.locator("#play-pause")).to_have_accessible_name("Pause")
    page.wait_for_function("document.getElementById('audio').currentTime > 0")
    page.locator("#play-pause").click()
    expect(page.locator("#play-pause")).to_have_accessible_name("Play")
    page.get_by_role("button", name="Save featured station").click()
    page.get_by_role("link", name="Favorites", exact=True).click()
    expect(page.get_by_role("heading", name="Favorites")).to_be_visible()
    expect(page.get_by_role("button", name="Play Classic Vinyl HD", exact=True)).to_be_visible()
    page.get_by_role("button", name="Settings", exact=True).filter(visible=True).click()
    page.get_by_label("Gruvbox theme").select_option("light")
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    page.get_by_role("button", name="Close", exact=True).click()
    page.get_by_role("link", name="Podcasts", exact=True).click()
    page.get_by_role("searchbox", name="Search podcasts").fill("Fixture")
    page.get_by_role("button", name="Fixture podcast Fixture producer", exact=True).click()
    page.get_by_role("button", name="Subscribe", exact=True).click()
    page.get_by_role("button", name="Download Fixture episode").click()
    expect(page.get_by_role("button", name="Remove download of Fixture episode")).to_be_visible()
    page.get_by_role("link", name="Signals", exact=True).click()
    page.get_by_role("searchbox", name="Search RSS feeds").fill("retro gaming")
    expect(page.get_by_role("button", name="Retro Dodo", exact=False).first).to_be_visible()
    page.get_by_role("button", name="Find more online").click()
    expect(page.get_by_role("heading", name="Feedrule results")).to_be_visible()
    expect(page.get_by_role("button", name="Additional fixture feed retro gaming")).to_be_visible()
    page.get_by_role("button", name="Add feed", exact=True).click()
    page.get_by_label("RSS feed URL").fill("https://fixture.example/reader.xml")
    page.get_by_role("button", name="Preview feed").click()
    page.get_by_role("button", name="Follow", exact=True).click()
    page.get_by_role("button", name="First fixture article Test publisher").click()
    assert page.locator(".article-text").inner_text() == "First paragraph.\n\nSecond paragraph."
    page.get_by_role("button", name="Save offline").click()
    context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    page.get_by_role("button", name="Saved articles").click()
    page.get_by_role("button", name="First fixture article Test publisher").click()
    expect(page.get_by_role("heading", name="First fixture article")).to_be_visible()
    page.get_by_role("link", name="Podcasts", exact=True).click()
    page.get_by_role("button", name="Downloads", exact=True).click()
    page.get_by_role("button", name="Fixture episode Downloaded").click()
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
    assert not errors, errors
    context.close()


def mobile(browser, base, output):
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Classic Vinyl HD")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    expect(page.get_by_role("link", name="Signals", exact=True)).to_be_visible()
    if output:
        page.wait_for_timeout(300)
        page.screenshot(path=str(output / "antenna-web-mobile.png"), animations="disabled")
    page.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=["chromium", "webkit"], default="chromium")
    parser.add_argument("--screenshots", type=Path)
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
                browser = getattr(playwright, args.engine).launch()
                offline_audio = args.engine == "chromium" or args.verify_offline_audio
                run(browser, base, args.screenshots, offline_audio)
                mobile(browser, base, args.screenshots)
                browser.close()
            print(f"{args.engine}: discovery, live audio, favorites, feeds, layout and offline cache checks passed")
            if offline_audio:
                print(f"{args.engine}: offline audio playback passed")
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
