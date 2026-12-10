"""Reframe a clip from its landscape source or from an existing vertical export."""

import json
import math

from stacked import CAMERA_HEIGHT, SCREEN_HEIGHT

WIDTH, HEIGHT = 1080, 1920
TRACK_FPS = 4
DEFAULT_FRAMING = dict(cameraHeight=37, cameraZoom=100, screenZoom=100,
                       screenX=50, screenY=50, follow=False)


def source_copy(clip):
    return clip.with_name(clip.stem + "-source.mp4")


def framing_source(clip, path):
    original = source_copy(path)
    if original.is_file():
        source = json.loads(original.with_suffix(".json").read_text())
        return original, source
    stacked = clip.get("layout") == "stack" and not clip.get("camera_fallback")
    return path, {
        "camera": (0, 0, WIDTH, CAMERA_HEIGHT) if stacked else None,
        "screen": (0, CAMERA_HEIGHT, WIDTH, SCREEN_HEIGHT) if stacked else
                  clip.get("fit_box") or (0, 0, WIDTH, HEIGHT),
        "original": False,
    }


def portrait_size(size):
    width = max(2, min(size) // 2 * 2)
    return width, max(2, round(width * 16 / 18) * 2)


def normalized_box(box, crop):
    x, y, width, height = box
    left, top, right, bottom = [
        edge * size // 20000 * 2
        for edge, size in zip(crop, (width, height, width, height))
    ]
    return x + left, y + top, max(2, right - left), max(2, bottom - top)


def camera_box(geometry, settings):
    crop = settings.get("cameraCrop")
    if crop:
        return normalized_box(geometry["screen"] if geometry["original"] else geometry["camera"], crop)
    return geometry["camera"]


def framing_options(raw, source):
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("Проверь настройки кадра.")
    settings = {}
    ranges = {"cameraHeight": (15, 65), "cameraZoom": (100, 250),
              "screenZoom": (100, 350), "screenX": (0, 100), "screenY": (0, 100)}
    for key, (low, high) in ranges.items():
        value = raw.get(key)
        if type(value) is not int or not low <= value <= high:
            raise ValueError("Проверь настройки кадра.")
        settings[key] = value
    if type(raw.get("follow")) is not bool:
        raise ValueError("Проверь автонаведение.")
    settings["follow"] = raw["follow"]
    crop = raw.get("screenCrop")
    if crop is not None:
        if (not isinstance(crop, list) or len(crop) != 4
                or any(type(edge) is not int or not 0 <= edge <= 10000 for edge in crop)
                or crop[2] - crop[0] < 500 or crop[3] - crop[1] < 500
                or settings["follow"]):
            raise ValueError("Проверь рамку обрезки экрана.")
        settings["screenCrop"] = crop
    camera_crop = raw.get("cameraCrop")
    if camera_crop is not None:
        if (not (source["camera"] or source["original"]) or not isinstance(camera_crop, list)
                or len(camera_crop) != 4
                or any(type(edge) is not int or not 0 <= edge <= 10000 for edge in camera_crop)
                or camera_crop[2] - camera_crop[0] < 500 or camera_crop[3] - camera_crop[1] < 500):
            raise ValueError("Проверь рамку вебкамеры.")
        settings["cameraCrop"] = camera_crop
    settings["height"] = HEIGHT * settings["cameraHeight"] // 200 * 2 if camera_box(source, settings) else 0
    return settings


def track_expression(points, axis):
    if len(points) == 1:
        return f"{points[0][axis]:.5f}"
    if len(points) == 2:
        first, last = points
        start, span = first[0], last[0] - first[0]
        return f"({first[axis]:.5f}+{last[axis] - first[axis]:.5f}*clip((t-{start:.3f})/{span:.3f},0,1))"
    mid = len(points) // 2
    return (f"if(lt(t,{points[mid][0]:.3f}),"
            f"{track_expression(points[:mid + 1], axis)},{track_expression(points[mid:], axis)})")


def panel_filter(box, height, zoom, center_x, center_y, *, fit=False, frame_width=WIDTH):
    x, y, width, source_height = box
    scale = (min if fit else max)(frame_width / width, height / source_height) * zoom / 100
    w, h = (max(2, int(min(value, target / scale) / 2) * 2)
            for value, target in ((width, frame_width), (source_height, height)))
    dw, dh = (min(target, max(2, round(value * scale / 2) * 2))
              for value, target in ((w, frame_width), (h, height)))
    return (
        f"crop={width}:{source_height}:{x}:{y}:exact=1,"
        f"crop={w}:{h}:x='clip(iw*({center_x})-ow/2,0,iw-ow)':"
        f"y='clip(ih*({center_y})-oh/2,0,ih-oh)':exact=1,"
        f"scale={dw}:{dh},pad={frame_width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1"
    )


def composition(index, geometry, settings, track, size=(WIDTH, HEIGHT), layout="fill"):
    width, frame_height = size
    camera = camera_box(geometry, settings)
    height = frame_height * settings["cameraHeight"] // 200 * 2 if camera else 0
    x = track_expression(track, 1) if track else settings["screenX"] / 100
    y = track_expression(track, 2) if track else settings["screenY"] / 100
    box = geometry["screen"]
    crop = settings.get("screenCrop")
    if crop:
        box = normalized_box(box, crop)
    if not height and layout == "fit" and not crop and not track:
        left, top, source_width, source_height = box
        return [
            f"[{index}:v]setpts=PTS-STARTPTS,crop={source_width}:{source_height}:{left}:{top}:exact=1,split=2[fit-bg][fit-fg]",
            f"[fit-bg]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=12:2,scale={width}:{frame_height},setsar=1[blur]",
            f"[fit-fg]scale={width}:{frame_height}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[front]",
            "[blur][front]overlay=(W-w)/2:(H-h)/2[framed]",
        ]
    screen = panel_filter(box, frame_height - height, settings["screenZoom"], x, y,
                          fit=bool(crop or (height and not track)), frame_width=width)
    if not height:
        return [f"[{index}:v]setpts=PTS-STARTPTS,{screen}[framed]"]
    camera_filter = panel_filter(camera, height, settings["cameraZoom"], .5, .5,
                                 fit=not crop and not track, frame_width=width)
    return [
        f"[{index}:v]setpts=PTS-STARTPTS,split=2[camera-source][screen-source]",
        f"[camera-source]{camera_filter}[framed-camera]",
        f"[screen-source]{screen}[framed-screen]",
        "[framed-camera][framed-screen]vstack=shortest=1[framed]",
    ]


def cached_track(path, clip):
    return clip.with_name(clip.stem + ("-track-original.json" if path != clip else "-track.json"))


def motion_track(path, geometry, duration, ffmpeg):
    """Follow a compact moving subject, holding position on cuts and ambiguous frames."""
    import numpy as np

    x, y, width, height = geometry["screen"]
    sw, sh = 160, max(32, min(160, round(160 * height / width)))
    raw = ffmpeg("-v", "error", "-threads", 2, "-i", path, "-t", duration,
                 "-an", "-sn", "-vf", f"fps={TRACK_FPS},crop={width}:{height}:{x}:{y}:exact=1,scale={sw}:{sh}",
                 "-pix_fmt", "gray", "-threads", 1, "-f", "rawvideo", "-")
    frames = np.frombuffer(raw, dtype=np.uint8).reshape((-1, sh, sw))
    mask = np.ones((sh, sw), dtype=bool)
    mask[:sh // 12] = mask[-(sh // 12):] = False
    if geometry["camera"] and geometry["original"]:
        cx, cy, cw, ch = geometry["camera"]
        left, top = int((cx - x) * sw / width), int((cy - y) * sh / height)
        right, bottom = math.ceil((cx + cw - x) * sw / width), math.ceil((cy + ch - y) * sh / height)
        mask[max(0, top - 4):bottom + 4, max(0, left - 4):right + 4] = False

    position = np.array([.5, .5])
    grid_x, grid_y = np.meshgrid(np.linspace(0, 1, sw), np.linspace(0, 1, sh))
    points, seen = [], 0
    for index in range(1, len(frames)):
        frame, prior = frames[index], frames[index - 1]
        delta = np.abs(frame.astype(np.int16) - prior)
        if np.any(mask) and (delta[mask] >= 22).mean() < .28:
            weights = np.maximum(delta - max(14, np.percentile(delta[mask], 75) + 10), 0) * mask
            box_w, box_h = max(8, sw // 4), max(8, sh // 3)
            integral = np.pad(weights.cumsum(0).cumsum(1), ((1, 0), (1, 0)))
            totals = (integral[box_h:, box_w:] - integral[:-box_h, box_w:]
                      - integral[box_h:, :-box_w] + integral[:-box_h, :-box_w])
            dx = (grid_x[:totals.shape[0], :totals.shape[1]] + box_w / (2 * sw) - position[0])
            dy = (grid_y[:totals.shape[0], :totals.shape[1]] + box_h / (2 * sh) - position[1])
            row, col = np.unravel_index((totals / (1 + 3 * (dx ** 2 + dy ** 2))).argmax(), totals.shape)
            patch = weights[row:row + box_h, col:col + box_w]
            energy = patch.sum()
            if energy and energy >= .53 * weights.sum() and (patch > 0).sum() >= 12:
                target = np.array([(patch * grid[row:row + box_h, col:col + box_w]).sum() / energy
                                   for grid in (grid_x, grid_y)])
                if not seen:
                    position = target
                    points.append([0, *position.round(5).tolist()])
                else:
                    movement = target - position
                    if np.linalg.norm(movement) > .035:
                        position += np.clip(movement * .5, -.11, .11)
                seen += 1
        if seen and (index % 2 == 0 or index == len(frames) - 1):
            points.append([index / TRACK_FPS, *position.round(5).tolist()])
    if seen < 3:
        return []
    last = points[-1]
    # Keep both ends of a hold so interpolation starts only when the subject moves again.
    return [point for i, point in enumerate(points)
            if i in (0, len(points) - 1) or points[i-1][1:] != point[1:] or points[i+1][1:] != point[1:]]
