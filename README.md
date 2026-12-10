# Antenna for the web

Antenna is an installable internet radio, podcast, and RSS player from Nebletech Industries. It runs as a website and as a Progressive Web App. It requires no account, API key, desktop installer, or app store.

**[Open Antenna](https://kingbonj.github.io/antenna-web/)**

## Install

Open Antenna once while connected. Use **Install app** in the header or the browser's installation controls.

| Platform | Install Antenna |
| --- | --- |
| Windows | Open the site in Chrome or Edge. Select the install icon in the address bar or find the install command in the browser menu. Pin Antenna from the Start menu if you want quick access. |
| macOS | In Safari 17 or later on macOS Sonoma or later, choose **File → Add to Dock**. In Chrome or Edge, use the install icon or the browser's install menu. |
| Linux | Open the site in Chrome or a Chromium build with web app installation enabled. Select the install icon or choose the browser's install command. Antenna appears in your applications menu. |

You can use Antenna in a normal browser tab too. Chrome and Edge recognize the manifest and start Antenna in a standalone window after installation. Menu labels can vary by browser version. [Browser installation guide](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Installing)

## Listen and read

- **Stations** plays compatible HTTPS radio streams. Search Radio Browser, filter by genre, add a private HTTPS stream by URL, and save stations to Favorites. Previous and Next wrap around the current station list.
- **Podcasts** searches Apple Podcasts and accepts RSS URLs. Subscribe to a series, play or share episodes, and download audio when the publisher allows browser downloads. The player supports seeking and uses the browser's media controls where available.
- **Signals** searches the bundled feed directory. **Find more online** adds English-language results from Feedrule. Follow RSS, Atom and JSON Feed publishers, preview and share articles, open the original page, or save a plain-text copy for offline reading.
- **Settings** includes Gruvbox light and dark themes, accent colours, and the optional RSS2JSON feed relay.
- The app, bundled directories and saved items can load offline after the first successful visit. Live radio and online discovery use an internet connection.

## Browser compatibility and privacy

The web port uses the browser's audio formats and HTTPS rules. Some stations use playlists or formats your browser cannot play. Podcast downloads require the audio host to allow cross-origin reads. If an RSS publisher blocks direct requests, you can choose **Try with feed relay** or enable it in Settings. The relay receives the feed URL and may return a shorter list of recent items. [Radio Browser](https://docs.radio-browser.info/) · [Apple Podcasts Search API](https://performance-partners.apple.com/search-api) · [Feedrule](https://feedrule.github.io/indexer/) · [RSS2JSON](https://rss2json.com/docs)

Favorites, subscriptions, settings, and downloads are stored in the browser profile or installed app's storage. Removing site data clears that library. Online station and podcast searches go to their respective providers. Feedrule lookups request public index files from GitHub. Choosing a stream, opening a feed, or displaying artwork contacts its host.

The Android app remains available in its own repository. Android-specific YouTube audio and offline downloads, DLNA and MPD receivers, alarms, and home-screen widgets are outside this browser release. [Antenna for Android](https://github.com/kingbonj/antenna)

## Run the source locally

Clone the repository and run a local web server from its root. No package installation or build is needed.

**Windows**

```powershell
git clone https://github.com/kingbonj/antenna-web.git
cd antenna-web
py -3 -m http.server 8000 --bind 127.0.0.1
```

**macOS or Linux**

```sh
git clone https://github.com/kingbonj/antenna-web.git
cd antenna-web
python3 -m http.server 8000 --bind 127.0.0.1
```

Open **http://localhost:8000**. Service workers require an HTTPS origin or localhost. Update the shell cache version in `sw.js` when publishing app changes on GitHub Pages.

Run `scripts/smoke.py --engine chromium` or `scripts/smoke.py --engine webkit` with Python after installing Playwright and the corresponding browser. Both tests exercise playback and check that cached audio can be read without a connection. Chromium also verifies that downloaded audio plays offline. Use `--verify-offline-audio` to require that check in WebKit. The Windows WebKit test build can read the cached audio bytes but returned a media error while decoding them offline. Safari on macOS has yet to be tested for offline podcast playback.

## License and credits

Antenna Web is a browser port of Antenna, which Nebletech Industries develops as a fork of RadioDroid by Alex Segler and its contributors. The port includes Antenna's artwork and public feed metadata. The [GNU General Public License, version 3](LICENCE) covers the application. [Attribution](NOTICE.md)
