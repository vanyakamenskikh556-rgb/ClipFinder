"""Export footage placed over the finished clip without replacing its audio."""

import math
from tempfile import TemporaryDirectory
from pathlib import Path

from captions import STYLES, prepare_subtitle_filter
from stacked import CAMERA_HEIGHT
from framing import composition

FRAME_WIDTH = 1080
FRAME_HEIGHT = 1920
PANEL_HEIGHT = FRAME_HEIGHT // 2
STUDIO_CLIP_HEIGHT = 1190


def fit_content_box(size):
    """The centered, sharp part of a clip exported with the blurred backdrop."""
    width, height = size
    scale = min(FRAME_WIDTH / width, FRAME_HEIGHT / height)
    w, h = (max(2, int(value * scale + 1e-8) // 2 * 2) for value in size)
    return (FRAME_WIDTH - w) // 4 * 2, (FRAME_HEIGHT - h) // 4 * 2, w, h


def crop_position(item, key):
    value = item.get(key, 50)
    if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 100:
        raise ValueError("Проверь положение кадра.")
    return round(value, 1)


def edit_segments(raw, available, duration, stacked):
    if not isinstance(raw, list) or len(raw) > 12:
        raise ValueError("В один клип можно добавить до 12 вставок.")
    segments = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("Проверь настройки вставки.")
        asset, start, end, mode = (item.get(key) for key in ("asset", "start", "end", "mode"))
        if not isinstance(asset, str) or asset not in available:
            raise ValueError("Футаж недоступен. Добавь его заново.")
        if (type(start) not in (int, float) or type(end) not in (int, float)
                or not math.isfinite(start) or not math.isfinite(end)
                or not 0 <= start < end <= duration + .05 or min(duration, end) - start < .24):
            raise ValueError("Укажи отрезок внутри клипа длительностью от 0,25 секунды.")
        if mode not in ("full", "below", "screen") or (mode == "screen" and not stacked):
            raise ValueError("Выбери раскладку для футажа.")
        segment = dict(asset=asset, start=round(start, 3), end=round(min(duration, end), 3), mode=mode)
        for key in ("cropX", "cropY", "clipY"):
            if key in item:
                segment[key] = crop_position(item, key)
        segments.append(segment)
    segments.sort(key=lambda item: item["start"])
    if any(first["end"] > second["start"] for first, second in zip(segments, segments[1:])):
        raise ValueError("Вставки пересекаются. Разведи их по времени.")
    return segments


def footage_credits(segments, assets):
    credits = []
    for key in dict.fromkeys(item["asset"] for item in segments):
        item = assets[key]
        if item.get("source"):
            credits.append(dict(title=item["title"], artist=item["artist"], license=item["license"],
                                license_url=item["license_url"], source=item["source"]))
    return credits


def credit_text(credits):
    return "\n".join(
        " · ".join(part for part in (item["title"], item["artist"], item["license"],
                                     item["source"], item["license_url"],
                                     "Футаж обрезан и вставлен в клип") if part)
        for item in credits
    )


def cover_panel(height, x=50, y=50):
    return (f"scale={FRAME_WIDTH}:{height}:force_original_aspect_ratio=increase:force_divisible_by=2,"
            f"crop={FRAME_WIDTH}:{height}:x=(iw-ow)*{x/100:.3f}:y=(ih-oh)*{y/100:.3f},setsar=1")


def render_edit(source, target, duration, segments, assets, words, style, ffmpeg, placement=None, fps=None,
                fit_box=None, framing=None):
    inputs = ["-threads", 2, "-i", source]
    rate = f",fps={fps:.3f}" if fps else ""
    framing_graph = []
    video_source = "0:v"
    camera_height = CAMERA_HEIGHT
    input_offset = 0
    if framing:
        original, geometry, settings, track = framing
        input_offset = int(original != source)
        if input_offset:
            inputs.extend(["-threads", 2, "-i", original])
        framing_graph = composition(input_offset, geometry, settings, track)
        video_source = "framed"
        camera_height = settings["height"]
    graph = [*framing_graph, f"[{video_source}]setpts=PTS-STARTPTS{rate}[base]"]
    previous = "base"
    below = {}
    for item in segments:
        if item["mode"] == "below":
            height = STUDIO_CLIP_HEIGHT if assets[item["asset"]].get("studio") else PANEL_HEIGHT
            below.setdefault(height, []).append(item)
    if below:
        streams = "[base]" + "".join(f"[upper{h}]" for h in below)
        graph = [*framing_graph, f"[{video_source}]setpts=PTS-STARTPTS{rate},split={len(below) + 1}{streams}"]
    for height, group in below.items():
        window = lambda item: f"gte(t,{item['start']:.3f})*lt(t,{item['end']:.3f})"
        active = "+".join(map(window, group))
        x_y = "(ih-oh)/2"
        for item in reversed(group):
            position = crop_position(item, "clipY") / 100
            x_y = f"if({window(item)},(ih-oh)*{position:.3f},{x_y})"
        foreground = ""
        if fit_box:
            x, y, w, h = fit_box
            foreground = f"crop={w}:{h}:{x}:{y}:exact=1,"
        graph.append(f"[upper{height}]{foreground}scale={FRAME_WIDTH}:{height}:"
                     f"force_original_aspect_ratio=increase:force_divisible_by=2,"
                     f"crop={FRAME_WIDTH}:{height}:y='{x_y}',setsar=1[panel{height}]")
        graph.append(f"[{previous}][panel{height}]overlay=enable='{active}'[split{height}]")
        previous = f"split{height}"
    for index, item in enumerate(segments, 1):
        asset = assets[item["asset"]]
        studio = asset.get("studio", False)
        if not studio:
            inputs.extend(["-stream_loop", -1])
        inputs.extend(["-threads", 1, "-i", asset["path"]])
        start, end = item["start"], item["end"]
        span = end - start
        top = STUDIO_CLIP_HEIGHT if studio else PANEL_HEIGHT
        y, height = {
            "full": (0, FRAME_HEIGHT),
            "below": (top, FRAME_HEIGHT - top),
            "screen": (camera_height, FRAME_HEIGHT - camera_height),
        }[item["mode"]]
        # A generated scene plays through once, even when the insert is resized.
        timing = (f"setpts=(PTS-STARTPTS)*{span / asset['duration']:.9f},"
                  f"fps={fps or 30:.3f},tpad=stop_mode=clone:stop=-1,") if studio else ""
        graph.append(
            f"[{index + input_offset}:v]{cover_panel(height, crop_position(item, 'cropX'), crop_position(item, 'cropY'))},"
            f"{timing}trim=duration={span + .04:.3f},"
            f"setpts=PTS-STARTPTS+{start:.3f}/TB[foot{index}]"
        )
        mixed = f"mix{index}"
        graph.append(f"[{previous}][foot{index}]overlay=y={y}:eof_action=pass:repeatlast=0:"
                     f"enable='gte(t,{start:.3f})*lt(t,{end:.3f})'[{mixed}]")
        previous = mixed
    with TemporaryDirectory(dir=target.parent, prefix="edit-") as work:
        temporary = Path(work) / "clip.mp4"
        if style in STYLES and words:
            graph.append(f"[{previous}]{prepare_subtitle_filter(work, words, style, placement)}[captioned]")
            previous = "captioned"
        credits = credit_text(footage_credits(segments, assets))
        metadata = ["-metadata", "comment=" + credits] if credits else []
        ffmpeg("-v", "error", *inputs, "-filter_complex_threads", 2, "-filter_complex", ";".join(graph),
               "-map", f"[{previous}]", "-map", "0:a:0?", "-t", duration,
               "-c:v", "libx264", "-threads", 2, "-preset", "veryfast", "-crf", 19,
               "-pix_fmt", "yuv420p", "-c:a", "copy", *metadata, "-movflags", "+faststart",
               temporary, cwd=work)
        temporary.replace(target)
