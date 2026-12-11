"""Refresh the browser fallback from public Chip Player JS search and sitemap metadata."""

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
from urllib.parse import quote, unquote, urlencode, urlsplit
from urllib.request import Request, urlopen
from xml.etree import ElementTree


SOURCE = "https://chiptune.app/"
GAME_ROOTS = (
    "Game Mods", "Nintendo", "Nintendo (NSFE)", "Nintendo Game Boy", "Nintendo SNES", "Nintendo 64",
    "Nintendo Game Boy Advance", "Sega Game Gear", "Sega Genesis", "Sega Master System", "VGM Rips",
)
QUERIES = (*GAME_ROOTS, "Protracker mod", "Amiga mod", "ModArchive xm", "ModArchive s3m", "Ultimate Mod Collection",
           "Contemporary Tracker", "Impulsetracker", "Farbrausch", "High Voltage SID Collection", "Project AY",
           "Gravis Ultrasound", "Game MIDI", "Demo MIDI", "Classical MIDI",
           "Super Mario", "Zelda", "Donkey Kong", "Kirby", "Metroid", "Mega Man", "Final Fantasy", "Chrono Trigger",
           "Castlevania", "F Zero", "Star Fox", "Streets of Rage", "Sonic", "Shinobi", "Contra", "Tetris", "Street Fighter",
           "Earthbound", "Secret of Mana", "Pokémon", "Doom", "Dune", "Lemmings", "Monkey Island", "Out Run", "Quake")
PLAYABLE = {"ay", "gbs", "nsf", "nsfe", "spc", "it", "mod", "s3m", "xm", "mid", "midi", "smf", "rmi",
            "vgm", "vgz", "gym", "s98", "dro", "sid", "v2m"}
OUTPUT = Path(__file__).resolve().parents[1] / "data/chip-catalogue.json"


def read(url):
    request = Request(url, headers={"User-Agent": "Antenna Web catalogue refresh"})
    with urlopen(request, timeout=30) as response:
        return response.read()


def paths(url):
    return [location.text for location in ElementTree.fromstring(read(url)).findall(".//{*}loc")]


def track_rows(query):
    params = urlencode({"query": query, "limit": 500}, quote_via=quote)
    return json.loads(read(f"{SOURCE}api/search?{params}"))["items"]


def write_catalogue(games, tracks):
    def entries(rows):
        return ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows)

    OUTPUT.write_text(f'{{"games":[\n{entries(games)}\n],"tracks":[\n{entries(tracks)}\n]}}\n', encoding="utf-8")


def main():
    songs = {}
    games = set()
    sitemap_urls = [url for url in paths(f"{SOURCE}sitemap.xml")
                    if re.fullmatch(r"sitemap-directories(?:-\d+)?\.xml", url.removeprefix(SOURCE))]
    with ThreadPoolExecutor(max_workers=4) as pool:
        for sitemap in pool.map(paths, sitemap_urls):
            for location in sitemap:
                path = unquote(urlsplit(location).path.removeprefix("/browse/"))
                parts = path.split("/")
                if len(parts) >= 2 and parts[0] in GAME_ROOTS and not parts[-1].startswith("- "):
                    if parts[0] != "VGM Rips" or len(parts) >= 3:
                        games.add(path)
        for rows in pool.map(track_rows, QUERIES):
            for row in rows:
                file, href, song_id = row["file"], row["href"], row["song_id"]
                if Path(file).suffix.lower().lstrip(".") not in PLAYABLE:
                    continue
                host = urlsplit(href).hostname
                if host == "gifx.co":
                    songs[file] = [song_id, file]
                elif host in {"api.modarchive.org", "modland.com"}:
                    songs[file] = [song_id, file, href]
    if not games or not songs:
        raise RuntimeError("The catalogue did not contain games and playable tracks")
    write_catalogue(sorted(games), (songs[file] for file in sorted(songs)))
    print(f"Saved {len(games):,} game folders and {len(songs):,} playable track paths to {OUTPUT.name}")


if __name__ == "__main__":
    main()
