"""Install the Antenna desktop launcher and its Electron runtime for the current Linux user."""

import argparse
import hashlib
import os
from pathlib import Path
import platform
import shlex
import shutil
import subprocess
from tempfile import TemporaryDirectory
from urllib.request import urlopen


VERSION = "45.7.0"
SHA256 = "12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d"
ASSET = f"electron-v{VERSION}-linux-x64.zip"
URL = f"https://github.com/electron/electron/releases/download/v{VERSION}/{ASSET}"


def install_runtime(data, archive):
    runtime = data / "runtime" / VERSION
    if (runtime / "electron").is_file():
        return runtime / "electron"
    runtime.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=runtime.parent, prefix="install-") as scratch:
        staging = Path(scratch)
        if archive is None:
            archive = staging / ASSET
            with urlopen(URL, timeout=30) as source, archive.open("wb") as target:
                shutil.copyfileobj(source, target)
        with archive.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != SHA256:
                raise SystemExit("The Electron archive did not match its published SHA-256 checksum.")
        extracted = staging / "runtime"
        subprocess.run(["unzip", "-q", str(archive.resolve()), "-d", str(extracted)], check=True)
        extracted.rename(runtime)
    return runtime / "electron"


def desktop_value(value):
    return str(value).replace("\\", "\\\\").replace("\n", "\\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, help="Use an already downloaded, verified Electron archive")
    args = parser.parse_args()
    if platform.system() != "Linux" or platform.machine() != "x86_64":
        raise SystemExit("This installer supports x86-64 Linux.")
    if not shutil.which("unzip"):
        raise SystemExit("Install unzip to extract the desktop runtime.")
    root = Path(__file__).resolve().parent.parent
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    electron = install_runtime(data / "antenna-desktop", args.archive)
    bin_dir = Path.home() / ".local/bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    launcher = bin_dir / "antenna-desktop"
    # Use Chromium's user namespace sandbox on an unprivileged Linux installation.
    command = shlex.join([str(electron), "--disable-setuid-sandbox", str(root / "desktop")])
    launcher.write_text(f'#!/bin/sh\nexec {command} "$@"\n')
    launcher.chmod(0o755)
    apps = data / "applications"
    apps.mkdir(parents=True, exist_ok=True)
    (apps / "antenna-desktop.desktop").write_text(f"""[Desktop Entry]
Type=Application
Name=Antenna Desktop
Comment=Listen to Antenna and keep it in the system tray
Exec="{desktop_value(launcher).replace(chr(34), chr(92) + chr(34))}"
Icon={desktop_value(root / 'assets/icon-192.png')}
Terminal=false
Categories=AudioVideo;Audio;
StartupWMClass=antenna-desktop
""")
    if shutil.which("update-desktop-database"):
        subprocess.run(["update-desktop-database", str(apps)], check=False)
    print(f"Installed Antenna Desktop at {launcher}")


if __name__ == "__main__":
    main()
