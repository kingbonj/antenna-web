"""Refresh the browser fallback from public Chip Player JS search and sitemap metadata."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
from urllib.parse import quote, unquote, urlencode, urlsplit
from urllib.request import Request, urlopen
from unicodedata import normalize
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
ALBUM_OUTPUT = OUTPUT.with_name("chip-game-listings.json")
ALBUM_TITLES = ("Chrono Trigger", "Tetris", "Battle Pinball", "The Legend of Zelda", "A Link to the Past", "Ocarina of Time",
                "Super Mario World", "Super Mario Bros 3", "Super Mario Kart", "Donkey Kong Country", "Kirby Super Star",
                "Mega Man 2", "Mega Man X", "Castlevania", "Super Castlevania IV", "Super Metroid", "Metroid",
                "Final Fantasy VI", "Final Fantasy IV", "Final Fantasy VII", "EarthBound", "Secret of Mana", "F Zero",
                "Star Fox", "Streets of Rage", "Streets of Rage 2", "Sonic the Hedgehog", "Sonic the Hedgehog 2",
                "Sonic the Hedgehog 3", "Shinobi", "Contra", "Street Fighter II", "Pokémon Red", "Doom", "Dune",
                "Lemmings", "The Secret of Monkey Island", "Monkey Island 2", "Out Run", "Quake", "Time",
                "Banjo Kazooie", "Super Mario 64", "Mario Kart 64", "GoldenEye 007", "Perfect Dark", "Yoshi's Island",
                "Donkey Kong Country 2", "Sonic CD", "Final Fantasy IX", "Pokémon Gold", "Metroid II", "Mega Man X2")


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


def normalized_title(title):
    return "".join(c for c in normalize("NFKD", title.casefold()) if c.isalnum())


def game_listing(path):
    params = urlencode({"path": path}, quote_via=quote)
    entries = json.loads(read(f"{SOURCE}api/browse?{params}"))
    return path, [{key: row[key] for key in ("path", "type", "songId", "href") if key in row}
                  for row in entries if row["type"] in ("file", "directory")]


def refresh_game_listings():
    games = json.loads(OUTPUT.read_text(encoding="utf-8"))["games"]
    candidates = []
    for path in games:
        title = path.rsplit("/", 1)[-1]
        short = re.sub(r"\s+\([^)]*\)$", "", title)
        candidates.append((path, normalized_title(title), normalized_title(short)))
    selected = set()
    for title in ALBUM_TITLES:
        term = normalized_title(title)
        matches = []
        for path, full, short in candidates:
            if term in (full, short) or (len(term) > 8 and term in short):
                matches.append((3 if term == full else 2 if term == short else 1, path))
        matches.sort(key=lambda item: (-item[0], item[1].startswith(("Game MIDI/", "Game Mods/")), item[1]))
        selected.update(path for _, path in matches[:4])
    with ThreadPoolExecutor(max_workers=4) as pool:
        listings = {path: rows for path, rows in pool.map(game_listing, sorted(selected)) if rows}
    if not listings:
        raise RuntimeError("The catalogue did not contain any game listings")
    lines = (f'{json.dumps(path, ensure_ascii=False)}:{json.dumps(rows, ensure_ascii=False, separators=(",", ":"))}'
             for path, rows in listings.items())
    ALBUM_OUTPUT.write_text("{\n" + ",\n".join(lines) + "\n}\n", encoding="utf-8")
    print(f"Saved {len(listings):,} complete game directories to {ALBUM_OUTPUT.name}")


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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game-listings", action="store_true", help="Refresh complete listings for selected game folders")
    args = parser.parse_args()
    refresh_game_listings() if args.game_listings else main()
