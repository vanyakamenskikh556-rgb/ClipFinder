"""Start the Windows executable or dispatch a packaged media worker."""

import os
import sys


def main():
    if len(sys.argv) >= 3 and sys.argv[1] == "--worker":
        # The executable doubles as its worker without requiring a separate Python install.
        worker = sys.argv[2]
        sys.argv = [worker, *sys.argv[3:]]
        if worker == "yt_dlp":
            import yt_dlp
            # Keep metadata JSON and path output independent of the Windows ANSI code page.
            sys.stdout.reconfigure(encoding="utf-8")
            sys.stderr.reconfigure(encoding="utf-8")
            yt_dlp.main()
            return 0
        if worker == "live_ingest":
            from live_ingest import main as ingest
            return ingest()
        return 2

    if "--self-test" in sys.argv:
        return self_test()

    from app import main as serve
    serve("--no-browser" not in sys.argv)
    return 0


def self_test():
    from pathlib import Path
    from tempfile import TemporaryDirectory

    # Load the native inference libraries in the packaged process.
    import faster_whisper
    import onnxruntime
    from app import media_info, render, run_ffmpeg
    from captions import render_captions
    from stacked import detector

    if not onnxruntime.get_available_providers() or not faster_whisper.WhisperModel:
        raise RuntimeError("The inference libraries did not load.")
    detector()
    with TemporaryDirectory(prefix="ClipFinder test ") as directory:
        folder = Path(directory)
        source, clip, captioned = (folder / name for name in ("тест.mp4", "vertical.mp4", "captioned.mp4"))
        run_ffmpeg("-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30",
                   "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", 2,
                   "-c:v", "libx264", "-threads", 2, "-c:a", "aac", source)
        render(source, clip, 0, 1, "fit")
        render_captions(clip, captioned, folder, [(0, .8, "Проверка")], "classic", run_ffmpeg)
        info = media_info(captioned)
        if info["size"] != (1080, 1920) or not info.get("audio_codec"):
            raise RuntimeError("The rendered clip has unexpected dimensions or no audio.")
    print("ClipFinder media smoke test passed")
    return 0


if __name__ == "__main__":
    if os.name == "nt":
        import multiprocessing
        multiprocessing.freeze_support()
    sys.exit(main())
