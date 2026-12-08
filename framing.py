"""Reframe a clip from its landscape source or from an existing vertical export."""

import json
import math

from stacked import CAMERA_HEIGHT, SCREEN_HEIGHT

WIDTH, HEIGHT = 1080, 1920
TRACK_FPS = 4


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
    settings["height"] = HEIGHT * settings["cameraHeight"] // 200 * 2 if source["camera"] else 0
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


def panel_filter(box, height, zoom, center_x, center_y, *, fit=False):
    x, y, width, source_height = box
    scale = (min if fit else max)(WIDTH / width, height / source_height) * zoom / 100
    w, h = (max(2, int(min(value, target / scale) / 2) * 2)
            for value, target in ((width, WIDTH), (source_height, height)))
    dw, dh = (min(target, max(2, round(value * scale / 2) * 2))
              for value, target in ((w, WIDTH), (h, height)))
    return (
        f"crop={width}:{source_height}:{x}:{y}:exact=1,"
        f"crop={w}:{h}:x='clip(iw*({center_x})-ow/2,0,iw-ow)':"
        f"y='clip(ih*({center_y})-oh/2,0,ih-oh)':exact=1,"
        f"scale={dw}:{dh},pad={WIDTH}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1"
    )


def composition(index, geometry, settings, track):
    height = settings["height"]
    x = track_expression(track, 1) if track else settings["screenX"] / 100
    y = track_expression(track, 2) if track else settings["screenY"] / 100
    screen = panel_filter(geometry["screen"], HEIGHT - height, settings["screenZoom"], x, y,
                          fit=bool(height and not track))
    if not height:
        return [f"[{index}:v]setpts=PTS-STARTPTS,{screen}[framed]"]
    camera = panel_filter(geometry["camera"], height, settings["cameraZoom"], .5, .5)
    return [
        f"[{index}:v]setpts=PTS-STARTPTS,split=2[camera-source][screen-source]",
        f"[camera-source]{camera}[framed-camera]",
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
