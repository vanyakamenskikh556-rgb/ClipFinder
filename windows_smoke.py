"""Verify the bundled runner and exercise its media relay using local fixtures."""

import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

from app import FFMPEG, media_info, run_ffmpeg
from live_relay import LiveRelay


def test_relay(folder):
    source = folder / "source.ts"
    captured = folder / "capture.ts"
    run_ffmpeg("-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=20",
               "-f", "lavfi", "-i", "sine=frequency=300", "-t", 1,
               "-c:v", "libx264", "-threads", 1, "-c:a", "aac", source)
    command = [str(FFMPEG), "-v", "error", "-i", str(source), "-map", "0", "-c", "copy", "-f", "mpegts", "-"]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as producer:
        relay = LiveRelay(producer.stdout)
        try:
            run_ffmpeg("-v", "error", "-i", relay.url, "-map", "0", "-c", "copy", captured)
        finally:
            if producer.poll() is None:
                producer.terminate()
            producer.wait(timeout=10)
            relay.close()
    info = media_info(captured)
    assert info["size"] == (160, 90) and info.get("audio_codec"), info


def test_server(command):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    with subprocess.Popen([*command, "--no-browser"], env={**os.environ, "CLIP_PORT": str(port)}) as server:
        try:
            base = f"http://127.0.0.1:{port}"
            for _ in range(240):
                if server.poll() is not None:
                    raise RuntimeError(f"ClipFinder exited with status {server.returncode}")
                try:
                    with urlopen(base + "/api/version", timeout=1) as response:
                        assert json.load(response)["version"]
                    break
                except OSError:
                    time.sleep(.5)
            else:
                raise RuntimeError("ClipFinder did not start.")
            for route in ("/ClipFinder", "/ClipFinder/live", "/ClipFinder/studio", "/api/footage/presets"):
                with urlopen(base + route, timeout=5) as response:
                    assert response.status == 200 and response.read(64), route
        finally:
            if server.poll() is None:
                if os.name == "nt" and len(command) == 1:
                    subprocess.run(["taskkill", "/PID", str(server.pid), "/T", "/F"],
                                   capture_output=True, timeout=15)
                else:
                    server.terminate()
                server.wait(timeout=15)


if __name__ == "__main__":
    executable = [str(Path(sys.argv[1]).resolve())] if len(sys.argv) > 1 else [sys.executable, "launcher.py"]
    subprocess.run([*executable, "--worker", "yt_dlp", "--version"], check=True, timeout=180)
    subprocess.run([*executable, "--self-test"], check=True, timeout=240)
    with TemporaryDirectory() as work:
        test_relay(Path(work))
    test_server(executable)
    print("ClipFinder startup, media, capture relay, and web pages passed")
