"""Find a stable webcam region and compose a vertical video from two crops."""

import math
import statistics
import subprocess
from itertools import product
from functools import lru_cache
from pathlib import Path

CAMERA_HEIGHT = 704
SCREEN_HEIGHT = 1920 - CAMERA_HEIGHT
CAMERA_POSITIONS = {
    "top-left": (0, 0), "top-right": (1, 0),
    "bottom-left": (0, 1), "bottom-right": (1, 1),
}
LAYOUTS = ("stack", "fit", "fill")


DETECTOR_SIZE = 640
DETECTOR_STRIDES = (8, 16, 32)
DETECTOR_OUTPUTS = [f"{kind}_{stride}" for stride in DETECTOR_STRIDES for kind in ("cls", "obj", "bbox")]


@lru_cache(maxsize=1)
def detector():
    from onnxruntime import InferenceSession, SessionOptions

    options = SessionOptions()
    options.intra_op_num_threads = 2
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    path = Path(__file__).with_name("models") / "face_detection_yunet_2023mar.onnx"
    return InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


def boxes_in_frame(raw, width, height):
    import numpy as np

    image = np.frombuffer(raw, dtype=np.uint8).reshape(DETECTOR_SIZE, DETECTOR_SIZE, 3)
    pixels = image.transpose(2, 0, 1)[None].astype(np.float32)
    outputs = detector().run(DETECTOR_OUTPUTS, {"input": pixels})
    found = []
    for index, stride in enumerate(DETECTOR_STRIDES):
        classes, objects, deltas = outputs[index * 3:index * 3 + 3]
        scores = np.sqrt(np.clip(classes[0, :, 0], 0, 1) * np.clip(objects[0, :, 0], 0, 1))
        for cell in np.flatnonzero(scores >= .60):
            row, col = divmod(int(cell), DETECTOR_SIZE // stride)
            dx, dy, log_width, log_height = deltas[0, cell]
            cx, cy = (col + dx) * stride, (row + dy) * stride
            w, h = np.exp([log_width, log_height]) * stride
            if 0 < cx < width and 0 < cy < height:
                found.append((float(scores[cell]),
                              ((cx - w / 2) / width, (cy - h / 2) / height, w / width, h / height)))
    return [box for _, box in sorted(found, reverse=True)[:12]]


def sample_frames(path, start, end, size, ffmpeg):
    import numpy as np

    width, height = size
    scale = DETECTOR_SIZE / max(width, height)
    sw, sh = max(2, even(width * scale)), max(2, even(height * scale))
    filters = f"scale={sw}:{sh},pad={DETECTOR_SIZE}:{DETECTOR_SIZE}:0:0"
    frames, faces = [], []
    for fraction in (.06, .20, .34, .50, .64, .79, .93):
        try:
            raw = ffmpeg("-v", "error", "-ss", start + (end - start) * fraction,
                         "-threads", 2, "-i", path, "-map", "0:v:0", "-frames:v", 1,
                         "-vf", filters, "-pix_fmt", "bgr24", "-threads", 1, "-f", "rawvideo", "-")
        except subprocess.CalledProcessError:
            continue
        if len(raw) == DETECTOR_SIZE * DETECTOR_SIZE * 3:
            frame = np.frombuffer(raw, dtype=np.uint8).reshape(DETECTOR_SIZE, DETECTOR_SIZE, 3)
            frames.append(frame[:sh, :sw])
            faces.append(boxes_in_frame(raw, sw, sh))
    return frames, faces


def stable_face(samples, position):
    def usable(box):
        x, y, w, h = box
        if not (.018 <= w <= .17 and .031 <= h <= .28):
            return False
        if position == "auto":
            return abs(x + w / 2 - .5) >= .16 or abs(y + h / 2 - .5) >= .22
        side, vertical = CAMERA_POSITIONS[position]
        return ((x + w / 2 >= .5) == side) and ((y + h / 2 >= .5) == vertical)

    def center(box):
        x, y, w, h = box
        return x + w / 2, y + h / 2

    def distance(a, b):
        ax, ay = center(a)
        bx, by = center(b)
        return math.hypot(ax - bx, ay - by)

    frames = [[box for box in frame if usable(box)] for frame in samples]
    best = None
    best_score = None
    minimum = max(3, math.ceil(len(samples) * .60))
    for frame in frames:
        for anchor in frame:
            matches = []
            for other in frames:
                nearby = [box for box in other if .55 <= box[3] / anchor[3] <= 1.8
                          and abs(center(box)[0] - center(anchor)[0]) <= .055
                          and abs(center(box)[1] - center(anchor)[1]) <= .085]
                if nearby:
                    matches.append(min(nearby, key=lambda box: distance(anchor, box)))
            if len(matches) < minimum:
                continue
            x, y = center(anchor)
            # Favor a persistent camera overlay over occasional centered faces in the game.
            edge = max(abs(x - .5), abs(y - .5))
            jitter = statistics.mean(distance(anchor, box) for box in matches)
            score = (len(matches), .20 * edge - jitter, anchor[3])
            if best_score is None or score > best_score:
                best = [statistics.median(values) for values in zip(*matches)]
                best_score = score
    return best


def even(value):
    return int(value) // 2 * 2


def edge_options(profile, start, stop, border, edge_distance):
    import numpy as np

    size = len(profile)
    start, stop = max(2, int(start)), min(size - 2, int(stop))
    choices = [(border, 0.)] if edge_distance else []
    if stop <= start:
        return choices
    baseline = float(np.median(profile[start:stop]))
    minimum = max(7., baseline * 1.45, baseline + 3.)
    candidates = sorted(range(start, stop), key=lambda i: profile[i], reverse=True)
    for i in candidates:
        if profile[i] < minimum:
            break
        if any(abs(i - j) <= 3 for j, _ in choices):
            continue
        choices.append((i + 1, float(profile[i])))
        if sum(score > 0 for _, score in choices) == 3:
            break
    return choices


def camera_bounds(frames, face):
    """Measure straight edges that persist around the face across several frames."""
    import numpy as np

    height, width = frames[0].shape[:2]
    x, y, w, h = (float(value) for value in face)
    x, y, fw, fh = x * width, y * height, w * width, h * height
    x1, y1 = x + fw, y + fh
    rows = slice(max(0, int(y - fh * .12)), min(height, int(y1 + fh * .12)))
    cols = slice(max(0, int(x - fw * .22)), min(width, int(x1 + fw * .22)))
    if rows.stop - rows.start < 6 or cols.stop - cols.start < 6:
        return None

    images = np.asarray(frames, dtype=np.int16)
    dx = np.median(np.abs(np.diff(images, axis=2)).mean(axis=3), axis=0)
    dy = np.median(np.abs(np.diff(images, axis=1)).mean(axis=3), axis=0)
    # A border continues through the scan strip. A logo or a short edge usually does not.
    xp = np.quantile(dx[rows, :], .35, axis=0)
    yp = np.quantile(dy[:, cols], .35, axis=1)
    left = edge_options(xp, x - 3.8 * fh, x - .2 * fw, 0, x < 3.2 * fh)
    right = edge_options(xp, x1 + .2 * fw, x1 + 3.8 * fh, width, width - x1 < 3.2 * fh)
    top = edge_options(yp, y - 2.4 * fh, y - .12 * fh, 0, y < 2 * fh)
    bottom = edge_options(yp, y1 + .17 * fh, y1 + 2.8 * fh, height, height - y1 < 2 * fh)

    best = None
    best_score = 0.
    for (l, ls), (r, rs), (t, ts), (b, bs) in product(left, right, top, bottom):
        cw, ch = r - l, b - t
        if not (1.45 * fh <= ch <= 4.8 * fh and 1.5 * fw <= cw <= width * .58
                and .80 <= cw / ch <= 2.65 and (ls or rs) and (ts or bs)):
            continue
        # Verify the line extends beyond the facial features into the room framing.
        scores = []
        for border, score, gradient, low, high in (
            (l, ls, dx.T, t, b), (r, rs, dx.T, t, b),
            (t, ts, dy, l, r), (b, bs, dy, l, r),
        ):
            if score:
                pad = max(1, (high - low) // 9)
                edge = gradient[max(0, border - 2):border + 1, low + pad:high - pad].max(axis=0)
                scores.append(float(np.quantile(edge, .35)))
        if min(scores, default=0) < 6:
            continue
        confidence = sum(min(score, 38) for score in scores) / len(scores)
        confidence += 8 * (len(scores) - 2)
        confidence -= 4 * abs(math.log((cw / ch) / (16 / 9)))
        if confidence > best_score:
            best, best_score = (l, t, r, b), confidence
    return best


def bounded_camera(size, sample_size, bounds):
    width, height = size
    sw, sh = sample_size
    l, t, r, b = bounds
    # Inset before scaling so antialiasing and chroma alignment cannot pull in a sliver of gameplay.
    inset = 4
    left = 2 * math.ceil((l + inset) * width / sw / 2)
    top = 2 * math.ceil((t + inset) * height / sh / 2)
    right = even((r - inset) * width / sw)
    bottom = even((b - inset) * height / sh)
    cw, ch = right - left, bottom - top
    if min(cw, ch) < 4:
        return None
    return cw, ch, left, top


def find_camera_crop(path, start, end, size, position, ffmpeg):
    width, height = size
    if width <= height:
        return None
    frames, faces = sample_frames(path, start, end, size, ffmpeg)
    face = stable_face(faces, position)
    bounds = camera_bounds(frames, face) if face else None
    if not bounds:
        return None
    return bounded_camera(size, (frames[0].shape[1], frames[0].shape[0]), bounds)


def stacked_composition(crop):
    w, h, x, y = crop
    return (
        "split=2[cam_input][screen_input];"
        f"[cam_input]crop={w}:{h}:{x}:{y},scale=1080:{CAMERA_HEIGHT}:"
        f"force_original_aspect_ratio=decrease:force_divisible_by=2,"
        f"pad=1080:{CAMERA_HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1[cam];"
        f"[screen_input]scale=1080:{SCREEN_HEIGHT}:force_original_aspect_ratio=decrease:"
        f"force_divisible_by=2,pad=1080:{SCREEN_HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1[screen];"
        "[cam][screen]vstack"
    )


def stacked_filter(path, start, end, size, position, ffmpeg):
    crop = find_camera_crop(path, start, end, size, position, ffmpeg)
    return stacked_composition(crop) if crop else None
