"""Look at a small sample of frames before publishing an automatic highlight."""

from functools import lru_cache

from highlights import THREADS, model_files

ACTION = (
    "an in-game screenshot from an action video game during a match, a playable 3D world",
    "live gameplay, a player fighting enemies or driving a vehicle through a game world",
    "a close-up of a real person visibly reacting in the foreground on a live broadcast",
    "Grand Theft Auto gameplay screenshot, a third person camera following a car or a playable character, minimap HUD",
    "a first-person or third-person shooter during a match, a player moving through the environment with a HUD",
)
IDLE = (
    "the item shop screen of a video game, a grid of cosmetic items and prices",
    "Fortnite Item Shop interface with purple menus and tabs, bundles and cosmetic skins or vehicles for sale",
    "the Fortnite locker screen with a preview of a skin standing next to a grid of characters",
    "a video game lobby, character selection, inventory, loadout settings or an outfit preview",
    "a static waiting screen, broadcast overlay background, a small webcam on a dark graphic",
    "a loading screen, sponsor bumper, game trailer logo or promotional title card",
)
CONVERSATION = (
    "a close-up of a real person speaking to camera, podcast interview or streamer facecam",
    "a person talking at a microphone in a podcast studio or reacting on a webcam",
)
EXPLICIT = (
    "explicit frontal nudity with visible genitals",
    "explicit sexual activity or pornography with visible nudity",
    "graphic gore with severe bloody injuries, exposed organs or dismemberment",
)
ORDINARY = (
    "ordinary fully clothed people talking, working or walking, including in video games",
    "a person in swimwear at the beach, a sports match, or fitness clothing",
    "a non-graphic action scene with game characters, normal gameplay and no visible injury",
    "a dark interface, colorful drawing, text, streamer webcam overlay, or a loading screen",
)

SCREEN_DEMO = (
    "a computer screen recording of a software tutorial, an application window being demonstrated",
    "a desktop screen share showing a website or a software application during a live presentation",
)

class VisualUnavailable(ValueError):
    pass

@lru_cache(maxsize=1)
def model():
    import numpy as np
    from onnxruntime import InferenceSession, SessionOptions
    from tokenizers import Tokenizer

    try:
        folder = model_files("clip-vision")
        options = SessionOptions()
        options.intra_op_num_threads = THREADS
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
        tokenizer.enable_padding(pad_id=49407, pad_token="<|endoftext|>")
        tokens = tokenizer.encode_batch(list(ACTION + IDLE + CONVERSATION + EXPLICIT + ORDINARY + SCREEN_DEMO))
        inputs = {
            "input_ids": np.asarray([token.ids for token in tokens], dtype=np.int64),
            "attention_mask": np.asarray([token.attention_mask for token in tokens], dtype=np.int64),
        }
        encoder = InferenceSession(str(folder / "onnx/text_model_quantized.onnx"), options,
                                   providers=["CPUExecutionProvider"])
        references = encoder.run(["text_embeds"], {key.name: inputs[key.name] for key in encoder.get_inputs()})[0]
        vision = InferenceSession(str(folder / "onnx/vision_model_quantized.onnx"), options,
                                  providers=["CPUExecutionProvider"])
        return vision, normalize(references)
    except Exception as error:
        raise VisualUnavailable("Модель проверки кадра недоступна. Проверь интернет для первой загрузки и повтори запуск.") from error

def normalize(values):
    import numpy as np

    return values / np.maximum(np.linalg.norm(values, axis=1, keepdims=True), 1e-8)

def frame_scores(frames):
    import numpy as np

    vision, reference = model()
    pixels = np.asarray(frames, dtype=np.float32) / 255
    mean = np.asarray([.48145466, .4578275, .40821073], dtype=np.float32)
    spread = np.asarray([.26862954, .26130258, .27577711], dtype=np.float32)
    pixels = ((pixels - mean) / spread).transpose(0, 3, 1, 2).copy()
    vectors = vision.run(["image_embeds"], {"pixel_values": pixels})[0]
    return normalize(vectors) @ reference.T

def shows_action(path, ffmpeg, start, end, *, has_dialogue=False, allow_screen_demo=False):
    import numpy as np

    frames = []
    for fraction in (.12, .38, .64, .86):
        time = start + (end - start) * fraction
        raw = ffmpeg("-v", "error", "-ss", time, "-threads", 2, "-i", path, "-map", "0:v:0",
                     "-frames:v", 1, "-vf", "crop=w=iw:h='min(ih,iw*16/9)',scale=224:224",
                     "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
        if len(raw) == 224 * 224 * 3:
            frames.append(np.frombuffer(raw, dtype=np.uint8).reshape((224, 224, 3)))
    if len(frames) < 3:
        return False

    # Reuploaded vertical clips often put the stream inside a blurred background.
    # Identify the sharp horizontal band by comparing it to both outer bands.
    full_frames = frames
    detail = np.abs(np.diff(np.asarray(frames, dtype=np.int16), axis=2)).mean(axis=(0, 2, 3))
    center = detail[83:141].mean()
    if center > 3 and center > 2.8 * max(detail[8:66].mean(), detail[158:216].mean(), .1):
        rows = np.linspace(77, 146, 224).round().astype(int)
        frames = [frame[rows] for frame in frames]

    differences = [np.mean(np.abs(a[42:182, 38:186].astype(np.int16) - b[42:182, 38:186]))
                   for a, b in zip(frames, frames[1:])]
    has_motion = sum(value >= 2.4 for value in differences) >= 2
    if not has_motion and not has_dialogue:
        return False

    if frames is full_frames:
        scores = frame_scores(frames)
    else:
        scores, full_scores = np.split(frame_scores(frames + full_frames), 2)
        # A crop can hide the shop tabs and make a cosmetic preview look playable.
        gameplay = full_scores[:, :len(ACTION)].max(axis=1)
        menus = full_scores[:, len(ACTION):len(ACTION) + 4].max(axis=1)
        if sum(menus - gameplay > .007) >= 2:
            return False
    idle_end = len(ACTION) + len(IDLE)
    idle = scores[:, len(ACTION):idle_end].max(axis=1)
    if has_dialogue:
        conversation = scores[:, idle_end:idle_end + len(CONVERSATION)].max(axis=1)
        if sum(conversation - idle > .012) >= 3:
            return True
    if allow_screen_demo and has_dialogue and max(differences) >= 2.4:
        screen_start = idle_end + len(CONVERSATION) + len(EXPLICIT) + len(ORDINARY)
        demo = scores[:, screen_start:].max(axis=1)
        if sum((demo > .25) & (demo > idle - .005)) >= 2:
            return True
    margins = scores[:, :len(ACTION)].max(axis=1) - idle
    return has_motion and (sum(value > .004 for value in margins) >= 3 or (
        sum(value > .009 for value in margins) >= 2 and margins.mean() > -.006
    ))


def explicit_frames(path, ffmpeg, start, end):
    """Screen the delivered framing at roughly two-second intervals."""
    import numpy as np

    raw = ffmpeg("-v", "error", "-ss", start, "-threads", 2, "-i", path, "-t", end - start,
                 "-an", "-filter_threads", 2, "-vf", "fps=1/2:round=up,scale=224:224",
                 "-pix_fmt", "rgb24", "-threads", 1, "-f", "rawvideo", "-")
    if not raw:
        return "unknown"
    frames = np.frombuffer(raw, dtype=np.uint8).reshape((-1, 224, 224, 3))
    index = len(ACTION) + len(IDLE) + len(CONVERSATION)
    hits = 0
    for offset in range(0, len(frames), 8):
        scores = frame_scores(frames[offset:offset + 8])
        ordinary = np.concatenate((scores[:, :index], scores[:, index + len(EXPLICIT):index + len(EXPLICIT) + len(ORDINARY)]), axis=1)
        explicit = scores[:, index:index + len(EXPLICIT)].max(axis=1)
        margin = explicit - ordinary.max(axis=1)
        hits += int(sum((margin > .016) & (explicit > .21)))
        if hits >= 2 or any((margin > .034) & (explicit > .24)):
            return "detected"
    return "clear"
