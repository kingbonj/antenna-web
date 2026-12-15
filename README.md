# Antenna for the web

Antenna is an installable app for internet radio, podcasts, Old Time Radio, chiptunes and RSS from Nebletech Industries. It runs as a website and as a Progressive Web App. It requires no account, API key, desktop installer, or app store.

**[Open Antenna](https://kingbonj.github.io/antenna-web/)**

## Install

Open Antenna once while connected. Use **Install app** in the header or the browser's installation controls.

| Platform | Install Antenna |
| --- | --- |
| Windows | Open the site in Chrome or Edge. Select the install icon in the address bar or find the install command in the browser menu. Pin Antenna from the Start menu if you want quick access. |
| macOS | In Safari 17 or later on macOS Sonoma or later, choose **File → Add to Dock**. In Chrome or Edge, use the install icon or the browser's install menu. |
| Linux | Open the site in Chrome or a Chromium build with web app installation enabled. Select the install icon or choose the browser's install command. Antenna appears in your applications menu. |

You can use Antenna in a normal browser tab too. Chrome and Edge recognize the manifest and start Antenna in a standalone window after installation. Menu labels can vary by browser version. [Browser installation guide](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Installing)

### Linux desktop launcher

On x86-64 Linux, start the local Antenna server on port 8000, then run `python3 scripts/install-desktop.py` using Python 3.11 or newer and `unzip`. Open **Antenna Desktop** from the applications menu. The installer verifies the Electron release checksum and installs the runtime for your user account.

Minimising or closing the Antenna Desktop window hides it in the system tray and keeps audio playing. Use **Show Antenna** or reopen the launcher to restore the same window. Select **Quit Antenna** in the tray to exit. Antenna Desktop keeps its library in a separate profile from the Chrome PWA.

## Listen and read

- **Stations** plays compatible HTTPS radio streams. Search Radio Browser by station name or genre. Use **More genres** to find filters including Soundtracks and Video game music, and keep the filter active while you search. Add a private HTTPS stream by URL, and save stations to Favorites. Previous and Next wrap around the current station list. If a stream fails, Antenna tries the station’s other address when one is listed and offers a link to the station’s website or official player when available.
- **Podcasts** searches Apple Podcasts and accepts RSS URLs. Subscribe to a series, play or share episodes, and download audio when the host allows the download. The player supports seeking and uses the browser's media controls where available.
- **OTR** searches titles in the Internet Archive’s Old Time Radio collection, including releases prepared by the Old Time Radio Researchers. Series are listed by episode number where the archive identifies one. Star a series or recording to add it to the tab’s **Favorites**. Download individual recordings to play them offline. [Internet Archive Old Time Radio](https://archive.org/details/oldtimeradio) · [Old Time Radio Researchers](https://www.otrr.org/)
- **Chipplayer** searches track names and game titles in the Chip Player JS catalogue. Select a game result or the game title beneath a track to open its track list in Antenna. Star the game to keep it in **Chipplayer → Favorites**. When live listings are unavailable, Antenna uses its saved catalogue and identifies partial track lists. MOD, MIDI, XM, S3M, VGZ, IT and SID files can play in Antenna and be saved as MP3s. Downloads use the track’s playback length, including the decoder’s loop count where applicable. SID downloads use the catalogue’s subtune timing when available and label the decoder’s estimate otherwise. MIDI loads its instrument bank on first use. In **Chipplayer → Downloads**, use **Download full track** to replace a saved preview, or **Convert WAV downloads to MP3** to reclaim space from earlier downloads, even while offline. [chiptune.app](https://chiptune.app/)
- **Signals** opens to **All feeds**, a newest-first timeline from the RSS, Atom and JSON Feed publishers you follow. The banner features a publisher feed. Under **Settings → RSS feeds**, **Article history (days)** controls how far back to show dated articles. It defaults to seven days. Undated articles and copies saved offline remain available. The reader uses the available tab width and shows images supplied by the feed. **Discover feeds** searches the bundled directory, and **Find more online** adds English-language results from Feedrule.
- **Settings** has Gruvbox themes, accent colours, the optional RSS2JSON feed relay, and version, licence and credits information. **Check for app updates** checks the current hosting address and offers to reload when a new build is ready. **Check for library updates** refreshes the station, podcast and RSS directories from the same address. Antenna keeps the refreshed library across app updates.
- **Downloads** in Podcasts, OTR and Chipplayer lists saved audio for offline playback. Use the trash icon beside a download to remove its file, or use **Delete all downloads** in Settings. Antenna Desktop saves audio files in the Antenna folder inside your system Downloads folder. Open it from Settings. The browser app uses browser storage for offline audio.
- Enable **Desktop notifications** under Settings to see track details when playback changes, as well as alerts for completed downloads and app updates. Use **Send test notification** to check delivery. Live radio shows song details from Rainwave’s public now-playing feed or readable Icecast and ICY metadata. The web app asks for browser permission before sending notifications.
- **Stations → Suggested stations** includes the official Rainwave and Nightride FM channels. Both groups ship with the app, and their stations also appear in the bundled radio catalogue.
- **History** keeps the 100 most recent plays on this device, including stations, podcast episodes, OTR recordings and chiptunes. Select **Clear history** to erase it. Selecting a previous live radio song tunes to its station.
- **Settings → Backup and restore** saves a single JSON file with preferences, subscriptions, favorites, custom stations, saved article links and playback history. Restore applies the backed-up preferences and merges library entries. Offline media, saved article copies, caches and browser permissions stay with their original profile.
- Use the view buttons beside each library page heading to switch between a list and tiles. Antenna remembers the choice separately for Stations, Favorites, Podcasts, OTR, Chipplayer and Signals.
- Drag the main navigation tabs to reorder them, or use **Settings → Navigation → Reorder tabs**. Choose a **Landing page** in the same section to set the screen that opens when you launch Antenna. Links to specific pages still open their destinations.
- Result lists start with up to 25 items. Select **Load more** at the bottom to display the next batch and fetch additional catalogue results when needed.
- Podcast search results show the latest episode title and publication date as rows come into view. Antenna checks the publisher feed and can use the Apple Podcasts listing when the feed is unavailable.
- Select **Change item** on a featured banner to search the section’s full local collection and any online catalogue it uses for discovery. You can also select **Feature a result** while searching. Antenna remembers the selection locally. **Use default** restores the original selection for that section.
- Select **Artwork** on a featured banner to give that section a different background. Search the artwork pool by genre or subject, or choose **Default artwork** to restore the original. Antenna downloads new artwork as you browse or select it and keeps viewed artwork available offline.
- Use the fullscreen button or **Ctrl+Shift+F** to hide the browser and window controls. Press Escape to leave fullscreen.
- Select the artwork or track details in the bottom player to open Now Playing. Live radio shows its stream address, format and available technical and station details. Use the down chevron or Escape to collapse the player.
- Use the keyboard’s browser **Back** and **Refresh** keys to go back or refresh the current view. Refreshing live results keeps the search term.
- Use **Copy link** on a station, podcast, feed, episode or article to copy its address. On a local checkout, directory station links open the hosted Antenna app, and private stream and feed links use the source address.
- Save an existing conversation URL under **Settings → ChatGPT** in each Antenna profile where you use the feature. **Ask ChatGPT** always opens that conversation and copies a prompt for you to paste and send. The prompt uses the available details, including live radio song metadata, podcast show notes and RSS excerpts. The button is available beside media items and in the player and playback history.
- The app, bundled directories and saved items can load offline after the first successful visit. Live radio, OTR recordings and online discovery use an internet connection.

## Browser compatibility and privacy

The web port uses the browser's audio formats and HTTPS rules. Some stations use playlists or formats your browser cannot play. Podcast downloads require the audio host to allow cross-origin reads. If an RSS publisher blocks direct requests, choose **Use relay for this feed** to allow the relay for that subscription, or enable it for all feeds in Settings. The relay receives the feed URL and may return a shorter list of recent items. [Radio Browser](https://docs.radio-browser.info/) · [Apple Podcasts Search API](https://performance-partners.apple.com/search-api) · [Feedrule](https://feedrule.github.io/indexer/) · [RSS2JSON](https://rss2json.com/docs)

Favorites, subscriptions, settings, and downloads are stored in the browser profile or installed app's storage. Removing site data clears that library. Online station and podcast searches go to their respective providers. OTR catalogue searches, cover images and audio requests go to the Internet Archive. Opening Chipplayer connects to chiptune.app. Feedrule lookups request public index files from GitHub. Choosing a stream, opening a feed, displaying artwork, or looking up a podcast’s latest episode contacts its host.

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

Open **http://localhost:8000**. Service workers require an HTTPS origin or localhost. For a release, update the app and shell versions in `index.html` and `sw.js`, then run `python3 scripts/stage-web.py` and commit the generated release alongside the source. Older release folders give open tabs immutable assets after an update. `python3 scripts/stage-web.py --check` validates the staged source. Directory files can be published independently for the library check to pick up.

Run `python3 scripts/smoke.py --engine chromium` or `python3 scripts/smoke.py --engine webkit --core` after installing Playwright and the corresponding browser. The WebKit core suite exercises startup, responsive layout, library migration, offline recovery and WAV conversion. Chromium also verifies that downloaded audio plays offline. Use `--verify-offline-audio` to require that check in WebKit. Real Safari and iOS playback need a separate device check.

## License and credits

Antenna Web is a browser port of Antenna, which Nebletech Industries develops as a fork of RadioDroid by Alex Segler and its contributors. The port includes Antenna's artwork and public feed metadata. The [GNU General Public License, version 3](LICENCE) covers the application. [Attribution](NOTICE.md)

The featured banner pool includes 20 original ImageGen scenes. [Artwork and generation prompts](assets/featured/README.md)
