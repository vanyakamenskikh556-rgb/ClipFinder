"""Trim the source timeline and insert pauses after assembling the clip layers."""

import math
import re
from pathlib import Path

from captions import ass_time


EFFECTS = {
    "snow": (6, 12, 72, "m -6 0 l -4 -4 0 -6 4 -4 6 0 4 4 0 6 -4 4", ("FFFFFF",)),
    "rain": (1.45, 28, -55, "m 0 0 l 3 0 -3 23 -6 23", ("FBE2B8",)),
    "sparks": (3, 10, 100, "m -4 0 l 0 -5 4 0 0 5", ("64CFFF",)),
    "confetti": (4.2, 20, 185, "m -4 -9 l 6 -6 3 9 -7 6", ("7D69FF", "66DCFF", "C3F27C", "FFBA77", "FF8DCD")),
    "dust": (13, 18, 160, "m -3 0 l -2 -2 0 -3 2 -2 3 0 2 2 0 3 -2 2", ("A0E1FD",)),
    "neon": (2.4, 15, -225, "m 0 0 l 4 1 -13 36 -17 34", ("FFEB52", "FF80B5", "DE7BFF")),
    "bubbles": (7, 12, 84, "m -11 -5 l -5 -11 5 -11 11 -5 11 5 5 11 -5 11 -11 5 "
                "m -9 -4 l -9 4 -4 9 4 9 9 4 9 -4 4 -9 -4 -9", ("FFEDA8",)),
}


def number(value, low, high):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError("Проверь время и настройки на таймлайне.")
    return float(value)


def timeline_options(raw, duration, directory):
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("Проверь таймлайн.")
    trim = raw.get("trim")
    if not isinstance(trim, list) or len(trim) != 2:
        raise ValueError("Укажи начало и конец клипа.")
    start = number(trim[0], 0, duration)
    end = min(duration, number(trim[1], 0, duration + .05))
    if end - start < .49:
        raise ValueError("Оставь в клипе хотя бы полсекунды.")

    def items(key):
        value = raw.get(key, [])
        if not isinstance(value, list) or len(value) > 6 or any(not isinstance(item, dict) for item in value):
            raise ValueError("На каждой дорожке может быть до шести элементов.")
        return value

    effects = []
    for item in items("effects"):
        kind, scope = item.get("kind"), item.get("scope")
        if not isinstance(kind, str) or kind not in EFFECTS or scope not in ("all", "game"):
            raise ValueError("Выбери эффект и область показа.")
        left = number(item.get("start"), 0, duration)
        right = min(duration, number(item.get("end"), 0, duration + .05))
        if right - left < .24:
            raise ValueError("Эффект должен идти хотя бы 0,25 секунды.")
        intensity = number(item.get("intensity"), 10, 100)
        if left < end and right > start:
            effects.append((kind, scope, left, right, intensity))

    banners = []
    for item in items("banners"):
        at = number(item.get("at"), 0, duration)
        pause = number(item.get("duration"), 1, 15)
        asset = item.get("asset")
        if not isinstance(asset, str) or not re.fullmatch(r"[a-f0-9]{32}", asset):
            raise ValueError("Добавь изображение или текст баннера.")
        path = directory / (asset + ".png")
        if not path.is_file():
            raise ValueError("Загрузи баннер заново.")
        if start <= at < end:
            banners.append((at, pause, path))
    banners.sort()
    if any(b[0] - a[0] < .05 for a, b in zip(banners, banners[1:])):
        raise ValueError("Разнеси баннеры по разным точкам таймлайна.")
    if not effects and not banners and start == 0 and end == duration:
        return None
    return start, end, effects, banners


def effect_filter(work, effects, camera_height):
    header = """[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Particle,Arial,24,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    events = []
    for kind, scope, start, end, intensity in effects:
        period, density, drift, vector, colors = EFFECTS[kind]
        top = camera_height if scope == "game" else 0
        count = max(3, round(density * intensity / 50))
        for index in range(count):
            x = 26 + (index * 197 + 97) % 1028
            phase = ((index * 73 + 19) % 101) / 101 * period
            cycle = start - phase
            while cycle < end:
                left, right = max(start, cycle), min(end, cycle + period)
                if right - left >= .012:
                    a, b = (left - cycle) / period, (right - cycle) / period
                    travel = 1920 - top + 64
                    x1, x2 = round(x + drift * a), round(x + drift * b)
                    if kind == "bubbles":
                        a, b = 1 - a, 1 - b
                    y1, y2 = round(top - 32 + travel * a), round(top - 32 + travel * b)
                    color = colors[index % len(colors)]
                    tags = rf"{{\an7\p1\1c&H{color}&\alpha&H35&\clip(0,{top},1080,1920)\move({x1},{y1},{x2},{y2})}}"
                    events.append(f"Dialogue: 0,{ass_time(left)},{ass_time(right)},Particle,,0,0,0,,{tags}{vector}\n")
                cycle += period
    (Path(work) / "effects.ass").write_text(header + "".join(events), encoding="utf-8")
    return "ass=effects.ass"


def timeline_graph(graph, previous, timeline, audio_present, banner_offset, fps, size=(1080, 1920)):
    start, end, _, banners = timeline
    # Snap the cut and pauses to output frames. Audio uses the exact same boundaries.
    frame = lambda time: round(time * fps) / fps
    start, end = frame(start), frame(end)
    pieces = []
    cursor = start
    for index, (at, pause, _) in enumerate(banners):
        at = min(end - 1 / fps, max(cursor, frame(at)))
        if at > cursor:
            pieces.append((cursor, at, None))
        pieces.append((at, at + frame(pause), index))
        cursor = at
    if cursor < end:
        pieces.append((cursor, end, None))

    graph.append(f"[{previous}]fps={fps:.3f},setpts=PTS-STARTPTS[timed]")
    if len(pieces) > 1:
        graph.append("[timed]split=" + str(len(pieces)) + "".join(f"[video{i}]" for i in range(len(pieces))))
    audio_count = sum(banner is None for _, _, banner in pieces)
    if audio_present and audio_count > 1:
        graph.append(f"[0:a]asplit={audio_count}" + "".join(f"[audio{i}]" for i in range(audio_count)))
    audio_index = 0
    for i, (left, right, banner) in enumerate(pieces):
        video = f"video{i}" if len(pieces) > 1 else "timed"
        duration = right - left
        if banner is None:
            graph.append(f"[{video}]trim=start={left:.6f}:end={right:.6f},setpts=PTS-STARTPTS[partv{i}]")
            if audio_present:
                label = f"audio{audio_index}" if audio_count > 1 else "0:a"
                graph.append(f"[{label}]atrim=start={left:.6f}:end={right:.6f},asetpts=PTS-STARTPTS,"
                             f"aresample=48000,aformat=channel_layouts=stereo,apad,atrim=duration={duration:.6f}[parta{i}]")
                audio_index += 1
        else:
            graph.append(f"[{video}]trim=start={left:.6f},trim=end_frame=1,setpts=PTS-STARTPTS,"
                         f"tpad=stop_mode=clone:stop_duration={duration:.6f},trim=duration={duration:.6f}[hold{i}]")
            width, height = size
            graph.append(f"[{banner_offset + banner}:v]scale={width}:{height},setsar=1[banner{i}]")
            graph.append(f"[hold{i}][banner{i}]overlay=repeatlast=1[partv{i}]")
            if audio_present:
                graph.append(f"anullsrc=r=48000:cl=stereo,atrim=duration={duration:.6f}[parta{i}]")
    graph.append("".join(f"[partv{i}]" for i in range(len(pieces))) + f"concat=n={len(pieces)}:v=1:a=0[finalvideo]")
    if audio_present:
        graph.append("".join(f"[parta{i}]" for i in range(len(pieces))) + f"concat=n={len(pieces)}:v=0:a=1[finalaudio]")
    return sum(right - left for left, right, _ in pieces)
