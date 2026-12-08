"""Platform details shared by the standalone server and its media workers."""

import os
import shutil
import sys
from pathlib import Path


def tool_command(module):
    if getattr(sys, "frozen", False):
        return [sys.executable, "--worker", module]
    if module == "live_ingest":
        return [sys.executable, "-B", str(Path(__file__).with_name("live_ingest.py"))]
    return [sys.executable, "-X", "utf8", "-m", module]


def media_binary(source, directory):
    executable = directory / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    if os.name == "nt":
        shutil.copyfile(source, executable)
    else:
        executable.symlink_to(source)
    return executable


def default_model_cache():
    if os.name == "nt":
        local = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
        return local / "ClipFinder" / "models"
    return Path(__file__).parent / ".models"


def node_command():
    bundled = Path(__file__).with_name("node") / "node.exe"
    return os.environ.get("CLIP_NODE") or (str(bundled) if bundled.is_file() else shutil.which("node"))
