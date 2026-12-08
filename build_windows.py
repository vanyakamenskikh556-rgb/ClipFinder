"""Build the portable Windows x64 distribution with PyInstaller."""

import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PAGES = ("index.html", "live.html", "style.css", "editor.js", "clip-card.js", "ball_escape_studio_v4.html")
PACKAGES = ("imageio_ffmpeg", "yt_dlp", "yt_dlp_ejs", "faster_whisper", "streamlink", "onnxruntime")


def main():
    if os.name != "nt":
        raise SystemExit("Run build_windows.py on Windows or use the GitHub Actions build.")
    command = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean",
               "--onedir", "--console", "--name", "ClipFinder"]
    for package in PACKAGES:
        command.extend(("--collect-all", package))
    for page in PAGES:
        command.extend(("--add-data", page + ":."))
    for directory in ("models", "footage-presets"):
        command.extend(("--add-data", f"{directory}:{directory}"))
    node = shutil.which("node")
    if node:
        version = subprocess.check_output([node, "--version"], text=True).strip()
        license_file = ROOT / "build" / "node" / "LICENSE"
        license_file.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"https://raw.githubusercontent.com/nodejs/node/{version}/LICENSE",
                                    timeout=30) as license_response:
            license_file.write_bytes(license_response.read())
        command.extend(("--add-binary", f"{node}:node", "--add-data", f"{license_file}:node"))
    subprocess.run([*command, "launcher.py"], cwd=ROOT, check=True)
    shutil.copyfile(ROOT / "README.md", ROOT / "dist" / "ClipFinder" / "README.md")


if __name__ == "__main__":
    main()
