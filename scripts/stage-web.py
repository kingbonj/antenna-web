"""Stage immutable first-party assets in the branch GitHub Pages serves."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import re


def stage(root, check):
    sources = sorted(path for path in root.iterdir() if path.suffix in {".js", ".mjs", ".css"} and path.name != "sw.js")
    digest = sha256()
    assets = {}
    for path in sources:
        content = path.read_text().replace("./vendor/", "../../vendor/")
        if path.suffix == ".css":
            content = content.replace("./assets/", "../../assets/")
        assets[path.name] = content.encode()
    stations = json.loads((root / "data/stations.json").read_text())
    suggestions = [station for station in stations if station.get("suggested")]
    assets["suggested-radio.js"] = ("export const suggestedRadio = " +
        json.dumps(suggestions, ensure_ascii=False, indent=2) + ";\n").encode()
    for name, data in assets.items():
        digest.update(name.encode() + b"\0" + data)
    release = f"releases/{digest.hexdigest()[:16]}"

    def write(path, contents):
        if check:
            if not path.is_file() or path.read_bytes() != contents:
                raise SystemExit(f"Staged release differs from source at {path.relative_to(root)}")
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(contents)

    for name, contents in assets.items():
        write(root / release / name, contents)
    for name in ("index.html", "sw.js"):
        path = root / name
        contents = re.sub(r'\./(?:releases/[0-9a-f]+/)?(app\.js|styles\.css)(\?v=\d+)',
                          rf'./{release}/\1\2', path.read_text())
        write(path, contents.encode())
    print(release)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check that the published assets match the source.")
    stage(Path(__file__).resolve().parents[1], parser.parse_args().check)
