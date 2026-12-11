# Attribution and modification notice

Antenna Web is developed by Nebletech Industries as a browser port of [Antenna for Android](https://github.com/kingbonj/antenna), a fork of RadioDroid by Alex Segler and the RadioDroid contributors. The port reuses the Antenna mark and original Antenna illustrations, public feed metadata, and part of the Radio Browser directory snapshot. The web app, platform integration, and user interface were built for this port. [Android attribution](https://github.com/kingbonj/antenna/blob/main/NOTICE.md)

- The offline station catalog is derived from [Radio Browser](https://www.radio-browser.info/), filtered to HTTPS stations. Stream providers retain rights to their programming and brands.
- Old Time Radio metadata and recordings are served by the [Internet Archive](https://archive.org/details/oldtimeradio), including collections prepared by the [Old Time Radio Researchers](https://www.otrr.org/). Each Archive item carries its source and rights information.
- Chipplayer searches the [Chip Player JS](https://chiptune.app/) catalogue and plays compatible files with its published WebAssembly decoder. The catalogue provider and its file hosts serve the music. [Chip Player JS source](https://github.com/mmontag/chip-player-js) · [Decoder provenance](vendor/chip-player-js/SOURCE.md)
- MIDI playback uses the Chip Player JS FluidLite synthesiser, the [midi-file parser](vendor/midi-file/SOURCE.md), and the [TimGM6mb SoundFont](vendor/timgm6mb/SOURCE.md).
- The saved Chipplayer search index contains file paths, song IDs and game folder names from the [public Chip Player JS catalogue](https://chiptune.app/browse) and [directory sitemaps](https://chiptune.app/sitemap.xml). Refresh it with `python3 scripts/refresh-chip-catalogue.py`.
- Chipplayer downloads use the [LAME](https://lame.sourceforge.io/) MP3 encoder through the LGPL-3.0 lamejs port. [Encoder provenance and corresponding source](vendor/lamejs/SOURCE.md)
- The bundled RSS directory derives from the Antenna catalog. Its sources include [Plenary](https://github.com/plenaryapp/awesome-rss-feeds), [StreamSphere](https://github.com/Martinviv/rss-sources), [Tidings RSS](https://github.com/fuxiaoai/tidings-rss), and public publisher subscription links identified through [Feedspot](https://rss.feedspot.com/) and [Feedrule](https://feedrule.github.io/indexer/).
- DM Sans and Instrument Serif are distributed under the SIL Open Font License. Their individual [DM Sans](assets/dmsans-OFL.txt) and [Instrument Serif](assets/instrumentserif-OFL.txt) license files accompany the fonts.

Copyright © 2026 Nebletech Industries for the Antenna Web modifications. Distributed under the [GNU General Public License, version 3](LICENCE).
