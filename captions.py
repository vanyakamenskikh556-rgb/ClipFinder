"""Generate styled, timed subtitles from an already exported clip."""

import json
import math
import os
import shutil
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from highlights import speech_model, speech_segments

STYLES = {
    # Text size, outline, border mode, dark background.
    "classic": (60, 5, 1, "&H00000000"),
    "highlight": (64, 5, 1, "&H00000000"),
    "box": (54, 7, 3, "&H38000000"),
}
FONT_DIRECTORY = Path("/System/Library/Fonts/Supplemental")
ACCENT = r"{\1c&H62E5FF&}"
WHITE = r"{\1c&HFFFFFF&}"


@dataclass(frozen=True)
class CaptionPlacement:
    start: float
    end: float
    x: float
    y: float
    scale: float

    def select_words(self, words):
        return [
            (max(self.start, start), min(self.end, end), text)
            for start, end, text in words
            if min(self.end, end) - max(self.start, start) >= .02
        ]


def caption_placement(raw, duration):
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("Проверь настройки субтитров.")
    start, end, x, y, scale = (raw.get(key) for key in ("start", "end", "x", "y", "scale"))
    if any(type(value) not in (int, float) or not math.isfinite(value) for value in (start, end, x, y, scale)):
        raise ValueError("Проверь время, позицию и размер субтитров.")
    end = min(end, duration) if end <= duration + .05 else end
    if not 0 <= start < end <= duration or end - start < .24:
        raise ValueError("Укажи участок для субтитров внутри клипа длительностью от 0,25 секунды.")
    if not (15 <= x <= 85 and 10 <= y <= 90 and 60 <= scale <= 160):
        raise ValueError("Проверь позицию и размер субтитров.")
    return CaptionPlacement(start, end, x, y, scale)


def transcribe(source, duration, directory, ffmpeg, speech_worker):
    cache = directory / "words.json"
    if cache.is_file():
        return json.loads(cache.read_text(encoding="utf-8"))
    with TemporaryDirectory(dir=directory, prefix="speech-") as work:
        audio = Path(work) / "clip.wav"
        ffmpeg("-v", "error", "-i", source, "-map", "0:a:0", "-vn",
               "-ac", 1, "-ar", 16000, "-c:a", "pcm_s16le", audio)
        words = []
        with speech_worker:
            if cache.is_file():
                return json.loads(cache.read_text(encoding="utf-8"))
            for segment in speech_segments(speech_model(), audio):
                for word in segment:
                    start = max(0, words[-1][1] if words else 0, float(word.start))
                    end = min(duration, float(word.end))
                    if end - start >= .035:
                        words.append((start, end, word.word.strip()))
            temporary = Path(work) / "words.json"
            temporary.write_text(json.dumps(words, ensure_ascii=False), encoding="utf-8")
            temporary.replace(cache)
        return words


def caption_groups(words, max_width=44):
    group = []
    width = 0
    for word in words:
        if group and (len(group) >= 6 or width + len(word[2]) > max_width
                      or word[0] - group[-1][1] > .50 or word[1] - group[0][0] > 2.8
                      or (len(group) >= 2 and group[-1][2].endswith((".", "!", "?")))):
            yield group
            group = []
            width = 0
        group.append(word)
        width += len(word[2]) + 1
    if group:
        yield group


def ass_time(seconds):
    whole, cs = divmod(round(seconds * 100), 100)
    minutes, s = divmod(whole, 60)
    h, m = divmod(minutes, 60)
    return f"{h}:{m:02}:{s:02}.{cs:02}"


def ass_text(value):
    # Prevent transcript punctuation from introducing ASS formatting commands.
    return " ".join(value.split()).translate(str.maketrans({"\\": "＼", "{": "｛", "}": "｝"}))


def caption_text(group, active=None, line_limit=25):
    tokens = [ass_text(word[2]) for word in group]
    if active is not None:
        tokens[active] = ACCENT + tokens[active] + WHITE
    widths = [len(word[2]) for word in group]
    if sum(widths) + len(widths) - 1 <= line_limit or len(group) < 2:
        return " ".join(tokens)
    split = min(range(1, len(tokens)),
                key=lambda i: abs(sum(widths[:i]) + i - sum(widths[i:]) - (len(tokens) - i)))
    return r"\N".join((" ".join(tokens[:split]), " ".join(tokens[split:])))


def dialogue(start, end, text):
    return f"Dialogue: 0,{ass_time(start)},{ass_time(end)},Caption,,0,0,0,,{text}\n"


def ass_document(words, style, placement=None):
    size, outline, border, background = STYLES[style]
    line_limit = 25
    position = ""
    if placement:
        size = round(size * placement.scale / 100)
        outline = round(outline * placement.scale / 100)
        x, y = round(1080 * placement.x / 100), round(1920 * placement.y / 100)
        line_limit = max(4, int((2 * min(x, 1080 - x) - 32) / (size * .72)))
        position = rf"{{\an5\pos({x},{y})}}"
    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,Arial,{size},&H00FFFFFF,&H00FFFFFF,{background},{background},-1,0,0,0,100,100,0,0,{border},{outline},0,2,100,100,350,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    events = []
    for group in caption_groups(words, max_width=min(44, 2 * line_limit)):
        end = group[-1][1]
        # Keep a long word readable when the caption sits close to an edge.
        text_prefix = position
        longest = max(len(word[2]) for word in group)
        if placement and longest > line_limit:
            text_prefix += rf"{{\fscx{max(1, round(100 * line_limit / longest))}}}"
        if style != "highlight":
            events.append(dialogue(group[0][0], end, text_prefix + caption_text(group, line_limit=line_limit)))
            continue
        for index, word in enumerate(group):
            next_start = group[index + 1][0] if index + 1 < len(group) else end
            events.append(dialogue(word[0], next_start, text_prefix + caption_text(group, index, line_limit)))
    return header + "".join(events)


def prepare_subtitle_filter(work, words, style, placement=None):
    subtitle = Path(work) / "clip.ass"
    subtitle.write_text(ass_document(words, style, placement), encoding="utf-8")
    filters = "ass=clip.ass"
    font = FONT_DIRECTORY / "Arial Bold.ttf"
    if os.name == "nt":
        font = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "arialbd.ttf"
    if font.is_file():
        fonts = Path(work) / "fonts"
        fonts.mkdir()
        shutil.copyfile(font, fonts / font.name)
        filters += ":fontsdir=fonts"
    return filters


def render_captions(source, output, directory, words, style, ffmpeg):
    with TemporaryDirectory(dir=directory, prefix="render-") as work:
        temporary = Path(work) / "clip.mp4"
        filters = prepare_subtitle_filter(work, words, style)
        ffmpeg("-v", "error", "-threads", 2, "-i", source, "-filter_threads", 1,
               "-vf", filters, "-map", "0:v:0", "-map", "0:a:0", "-c:v", "libx264",
               "-threads", 2, "-preset", "veryfast", "-crf", 22, "-pix_fmt", "yuv420p",
               "-c:a", "copy", "-movflags", "+faststart", temporary, cwd=work)
        temporary.replace(output)
