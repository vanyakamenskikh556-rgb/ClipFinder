"""Flag profanity and potentially explicit content in the exported clip."""

import re
import subprocess
import tempfile
from pathlib import Path

from highlights import read_lines, speech_model
from visual import explicit_frames

PROFANITY = re.compile(
    r"(?<!\w)(?:бл[яе](?:д[ьи]\w*|ть|ха|ди)?|[её]б(?:ать|ан\w*|ал\w*|ас\w*|л\w*|ош\w*)"
    r"|(?:за|вы|про|от|под|раз|по|у|на|при|пере|до|въ|съ|объ)[её]б\w*"
    r"|(?:на|по|до|о|ни|не|за|вы)?ху(?:й\w*|[яиюеё]\w*)"
    r"|(?:рас|от|за|про|вы|на)?пизд\w*|муд(?:ак\w*|ил\w*)"
    r"|(?:mother)?fuck\w*|shit(?:ty|s|head)?|bitch(?:es)?|asshole(?:s)?|cunt(?:s)?)(?!\w)",
    re.IGNORECASE,
)
EXPLICIT_SPEECH = re.compile(
    r"\b(?:порнограф\w*|минет\w*|мастурбир\w*|мастурбац\w*|секс\s+крупным планом"
    r"|половые органы|расчлен[её]н\w*|кишки наружу|explicit (?:sex|nudity)|pornograph\w*)\b",
    re.IGNORECASE,
)


def review_speech(text, *, audio_present):
    profanity = "detected" if PROFANITY.search(text) else "clear" if text or not audio_present else "unknown"
    explicit = "detected" if EXPLICIT_SPEECH.search(text) else "clear" if text or not audio_present else "unknown"
    return profanity, explicit


def review_clip(path, ffmpeg, duration, audio_present):
    text = ""
    if audio_present:
        try:
            with tempfile.TemporaryDirectory(dir=path.parent) as folder:
                wav = Path(folder) / "review.wav"
                ffmpeg("-v", "error", "-y", "-i", path, "-vn", "-ac", 1, "-ar", 16000,
                       "-c:a", "pcm_s16le", wav)
                text = " ".join(line.text for line in read_lines(speech_model(), wav, 0))
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            print(f"Clip speech review failed: {error}", flush=True)
    profanity, explicit = review_speech(text, audio_present=audio_present)
    if explicit != "detected":
        try:
            visual = explicit_frames(path, ffmpeg, 0, duration)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            print(f"Clip visual review failed: {error}", flush=True)
            visual = "unknown"
        if visual == "detected" or visual == "unknown":
            explicit = visual
    return {"profanity": profanity, "adult": explicit}


def rejected(review, options):
    return any(options.get(f"exclude_{key}") and value == "detected"
               for key, value in review.items())
