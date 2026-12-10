"""Find self-contained highlights in a bounded sample of the recording's speech."""

import math
import os
import re
import subprocess
import threading
import wave
from heapq import nlargest
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from runtime import default_model_cache
from twitch_chat import peak_for

POSITIVE = (
    ("Неожиданный финал", "Короткая смешная история с завязкой и неожиданной концовкой. Ожидание оборачивается абсурдным результатом."),
    ("Игровой фейл", "Игрок пробует выполнить рискованный план, случайно нажимает не туда, и его ошибка приводит к абсурдным последствиям."),
    ("Напряжённый игровой момент", "Рискованное решение, напряжённая попытка спастись или победить и яркая развязка игрового эпизода."),
    ("Шутка или перепалка", "Смешной обмен репликами, остроумный ответ, неожиданное признание или реакция собеседника."),
    ("История с развязкой", "Увлекательный короткий рассказ: произошло что-то необычное, возникла проблема, и рассказчик раскрывает, чем всё закончилось."),
    ("Неожиданное раскрытие", "Стример раскрывает удивительную цифру или факт, показывает доказательство и объясняет, почему это важно."),
    ("Мнение с аргументом", "Ведущий делает небанальное сравнение или чётко формулирует личный вывод, приводит конкретную деталь и объясняет её последствия."),
)
ROUTINE = (
    "Проверка микрофона и звука. Приветствие чата, ожидание начала стрима или настройки трансляции.",
    "Обычное обсуждение расписания, пауза, просьба подождать, технические настройки, монтаж или организация стрима.",
    "Реклама, промокод, благодарность за подписку и напоминание поставить лайк, подписаться или перейти по ссылке.",
    "Рутинная езда по городу: поворот, светофор, дорога в магазин, просмотр карты. Обычная навигация по меню и управление персонажем.",
    "Ведущий обсуждает технические детали, возвращает демонстрацию экрана и описывает то, что сейчас на экране. Собеседник просто соглашается.",
    "Длинное перечисление характеристик и общих похвал без примера или результата. Регулярные повторы одной и той же мысли.",
)
CONTEXT_ROUTINE = (
    "Обычная беседа за кадром о том, что люди смотрели, читали или собираются посмотреть. Обмен мнениями без конкретного события, сюрприза или результата.",
    "Разрозненные разговоры во время игры, короткие повторы и ругань. На экране обычные действия, а в конце нет ясного результата.",
    "Стример открывает следующую игру, смотрит заставку, выбирает настройки, ждёт результат или обещает, что дальше будет интереснее.",
)
OPENING_REFERENCES = (
    "Зрителю с первой фразы понятна интрига. Ведущий задаёт конкретный вопрос, делится неожиданной мыслью или сразу называет проблему и ставки.",
    "Ведущий начинает с конкретной ситуации: что произошло, в чём риск или какой результат хочется увидеть.",
    "Продолжение предыдущей мысли с придаточного предложения или обрывка фразы. Слушатель не знает, о чём и о ком речь.",
    "Приветствие, длинная вводная реплика, слова-паразиты, обычное согласие с собеседником или отсылка к предыдущей части ролика.",
)
MODEL_FILES = {
    "clip-vision": (
        "Xenova/clip-vit-base-patch32", "6b7c523703ae26e39be4b03774966f8571c7f523",
        ("tokenizer.json", "onnx/text_model_quantized.onnx", "onnx/vision_model_quantized.onnx"),
    ),
    "whisper-base": (
        "Systran/faster-whisper-base", "ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66",
        ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt"),
    ),
    "e5": (
        "Xenova/multilingual-e5-small", "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
        ("tokenizer.json", "onnx/model_quantized.onnx"),
    ),
}
THREADS = min(os.cpu_count() or 2, 4)
MODEL_CACHE_LOCK = threading.Lock()
MAX_CLIP_SECONDS = 120
ANALYSIS_SECONDS = 300
BOUNDARY_CONTEXT = 18
DANGLING = set("и а но что как когда потому если чтобы слишком очень просто в на к за с со от у до по про для the a an and but so because if to of with in on at for that which".split())
OPEN_ENDING = re.compile(
    r"\b(?:сейчас|щас|теперь|давайте)\s+(?:я\s+|вам\s+)?(?:покажу|объясню|расскажу|посмотрим|проверим)"
    r"\b|\b(?:вот что (?:произошло|случилось)|знаете что|watch this|let me show you)\b",
    re.IGNORECASE,
)
DEPENDENT_OPENING = re.compile(
    r"^\W*(?:(?:и |а )?(?:потому что|поэтому|так как|всё это|все это|в результате этого)|"
    r"(?:но |и )?по итогу вс[её], что я|как я (?:уже )?(?:говорил|сказал)|"
    r"который|которая|которое|которые|чтобы|because|so that|which)\b",
    re.IGNORECASE,
)
CALL_TO_ACTION = re.compile(
    r"(?:^|[.!?]\s+)\W*(?:(?:а |и )?(?:подписывайтесь|подпишись|(?:ставьте|оставьте|оставляйте) лайки?|"
    r"(?:пишите|напишите) в комментариях|увидимся в следующем видео)|"
    r"like and subscribe|subscribe to (?:the|my) channel)\b",
    re.IGNORECASE,
)

class SpeechUnavailable(RuntimeError):
    pass

@dataclass(frozen=True)
class Line:
    start: float
    end: float
    text: str

@dataclass(frozen=True)
class Candidate:
    start: float
    duration: float
    text: str
    delivery: float
    payoff: Line
    opening: str = ""

@dataclass(frozen=True)
class Highlight:
    start: float
    duration: float
    reason: str
    text: str
    payoff: Line | None
    score: int = 0


def analysis_blocks(duration):
    """Keep enough context around each five-minute boundary to finish a thought."""
    for start in range(0, math.ceil(duration), ANALYSIS_SECONDS):
        yield max(0, start - BOUNDARY_CONTEXT), min(duration, start + ANALYSIS_SECONDS + BOUNDARY_CONTEXT)

def model_files(name):
    with MODEL_CACHE_LOCK:
        return ensure_model_files(name)


def ensure_model_files(name):
    cache = Path(os.environ.get("CLIP_MODEL_CACHE") or default_model_cache())
    directory = cache / name
    repo, revision, files = MODEL_FILES[name]
    for name in files:
        target = directory / name
        if target.is_file() and target.stat().st_size:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_name(target.name + ".part")
        try:
            subprocess.run(
                ["curl", "--fail", "--location", "--silent", "--show-error", "--retry", "1",
                 "--connect-timeout", "10", "--max-time", "180", "--output", str(temporary),
                 f"https://huggingface.co/{repo}/resolve/{revision}/{name}"],
                capture_output=True, check=True, timeout=220,
            )
            temporary.replace(target)
        finally:
            temporary.unlink(missing_ok=True)
    return directory

@lru_cache(maxsize=1)
def speech_model():
    from faster_whisper import WhisperModel

    return WhisperModel(str(model_files("whisper-base")), device="cpu",
                        compute_type="int8", cpu_threads=THREADS)

@lru_cache(maxsize=1)
def text_model():
    from onnxruntime import InferenceSession, SessionOptions
    from tokenizers import Tokenizer

    directory = model_files("e5")
    settings = SessionOptions()
    settings.intra_op_num_threads = THREADS
    settings.inter_op_num_threads = 1
    settings.add_session_config_entry("session.intra_op.allow_spinning", "0")
    model = InferenceSession(str(directory / "onnx/model_quantized.onnx"), settings,
                             providers=["CPUExecutionProvider"])
    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=128)
    tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
    return model, tokenizer

def encode(texts, prefix):
    import numpy as np

    model, tokenizer = text_model()
    inputs = {item.name for item in model.get_inputs()}
    batches = []
    for index in range(0, len(texts), 12):
        tokens = tokenizer.encode_batch([prefix + text for text in texts[index:index + 12]])
        mask = np.array([token.attention_mask for token in tokens], dtype=np.int64)
        values = {
            "input_ids": np.array([token.ids for token in tokens], dtype=np.int64),
            "attention_mask": mask,
            "token_type_ids": np.zeros_like(mask),
        }
        hidden = model.run(None, {key: values[key] for key in inputs})[0]
        pooled = (hidden * mask[:, :, None]).sum(axis=1) / mask.sum(axis=1, keepdims=True)
        batches.append(pooled / np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-8))
    return np.concatenate(batches)

@lru_cache(maxsize=1)
def reference_vectors():
    return encode([text for _, text in POSITIVE] + list(ROUTINE), "query: ")

def speech_regions(duration, sound, motion, complete=False, fast=False, reserve=None):
    """Cover the whole timeline with samples and reserve part of the budget for activity."""
    if duration <= (120 if fast else 180):
        return [(0, duration)]
    width = 100 if complete else 42
    total_windows = min(12 if complete else 24, max(3, round(duration / 110)))
    if fast:
        total_windows = min(total_windows, 6 if complete else 8)
    starts = list(range(0, int(duration), width))
    strengths = []
    for start in starts:
        values = [
            activity_at(sound, motion, i)
            for i in range(start, min(start + width, round(duration)))
        ]
        strongest = nlargest(8, values)
        strengths.append(sum(strongest) / max(1, len(strongest)))
    coverage_count = min(len(starts), (total_windows + 2) // 3 if complete else (total_windows + 1) // 2)
    indices = {
        min(len(starts) - 1, (2 * index + 1) * len(starts) // (2 * coverage_count))
        for index in range(coverage_count)
    }
    for index in sorted(range(len(starts)), key=lambda index: -strengths[index]):
        if len(indices) >= total_windows:
            break
        indices.add(index)
    overlap = 22 if complete else 4
    if reserve is not None:
        reserve.extend(
            (max(0, starts[i] - overlap), min(duration, starts[i] + width + overlap))
            for i in sorted(set(range(len(starts))) - indices, key=lambda i: -strengths[i])
        )
    return [(max(0, starts[i] - overlap), min(duration, starts[i] + width + overlap))
            for i in sorted(indices)]

def speech_segments(model, audio):
    import numpy as np

    with wave.open(str(audio), "rb") as wav:
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32)
    segments, _ = model.transcribe(
        samples / 32768, language=None, beam_size=2, vad_filter=True,
        word_timestamps=True, condition_on_previous_text=False,
        vad_parameters={"min_silence_duration_ms": 400},
    )
    for segment in segments:
        words = [word for word in (segment.words or []) if word.word.strip()]
        if words and segment.no_speech_prob <= .75 and segment.avg_logprob >= -1.25:
            yield words


def read_lines(model, audio, offset, *, recognized=None, on_progress=None):
    lines = []
    group = []
    reported = 0
    for words in speech_segments(model, audio):
        elapsed = int(words[-1].end)
        if on_progress and elapsed >= reported + 10:
            on_progress(elapsed)
            reported = elapsed
        for word in words:
            if recognized is not None:
                recognized.append((offset + (word.start + word.end) / 2, word.word.strip()))
            if group and (word.start - group[-1].end > .65 or group[-1].word.rstrip().endswith((".", "!", "?"))):
                lines.append(Line(float(offset + group[0].start), float(offset + group[-1].end),
                                  "".join(item.word for item in group).strip()))
                group = []
            group.append(word)
    if group:
        lines.append(Line(float(offset + group[0].start), float(offset + group[-1].end),
                          "".join(item.word for item in group).strip()))
    return lines

def candidates_from(lines, region, duration, length, require_payoff=False):
    """Keep enough setup and prefer clip boundaries in pauses."""
    candidates = []
    for index, first in enumerate(lines):
        previous = lines[index - 1] if index else None
        earliest = previous.end if previous else region[0]
        start = min(first.start, max(earliest, first.start - .55))
        end = min(duration, start + length)
        chosen = []
        for line in lines[index:]:
            if line.start > end:
                break
            if require_payoff and chosen and line.start - chosen[-1].end > 2.8:
                break
            if line.end > end + .06:
                if line.end + .2 <= min(duration, start + min(30, length + 2.5), region[1]):
                    chosen.append(line)
                    end = line.end + .2
                else:
                    end = line.start - .06
                break
            chosen.append(line)
        if not chosen or chosen[-1].end > end + .06:
            continue
        if require_payoff:
            final = chosen[-1]
            final_words = re.findall(r"\b\w+\b", final.text.lower())
            complete = final.text.endswith((".", "!", "?"))
            next_index = index + len(chosen)
            next_start = lines[next_index].start if next_index < len(lines) else region[1]
            if (not final_words or final_words[-1] in DANGLING
                    or (not complete and next_start - final.end < .9)):
                continue
            end = min(end, final.end + .45)
            start = max(earliest, min(start, end - 13.55))
            if end - start < 13.5:
                continue
        elif end - start < max(15, length - 3):
            continue
        text = " ".join(line.text for line in chosen)
        word_count = len(re.findall(r"\b\w+\b", text))
        span = chosen[-1].end - first.start
        if not 9 <= word_count or span < 3 or (end > region[1] + .1 and region[1] < duration):
            continue
        if first.start - start > 3 or end - chosen[-1].end > min(10, length * .53):
            continue
        close = 1 if text.endswith((".", "!", "?")) else 0
        delivery = (.02 * min(1, span / (length * .7)) + .007 * close
                    - .006 * min(1, (end - chosen[-1].end) / 8))
        candidates.append(Candidate(round(start, 2), round(end - start, 2), text, delivery, chosen[-1]))
    return candidates

def story_candidates(lines, region, target):
    results = []
    for index, first in enumerate(lines):
        if DEPENDENT_OPENING.match(first.text) or CALL_TO_ACTION.search(first.text):
            continue
        initial = first.text.lstrip(" «„“\"—–-(")[:1]
        if index == 0 and first.start - region[0] < .24 and initial.islower():
            continue
        if index:
            previous = lines[index - 1]
            gap = first.start - previous.end
            minimum_gap = .24 if previous.text.endswith((".", "!", "?")) else 1.55
            if gap < minimum_gap:
                continue
        earliest = lines[index - 1].end if index else region[0]
        start = min(first.start, max(earliest, first.start - .35))
        chosen = []
        for offset, line in enumerate(lines[index:], index):
            if CALL_TO_ACTION.search(line.text) or (chosen and line.start - chosen[-1].end > 3.2):
                break
            chosen.append(line)
            following = lines[offset + 1].start if offset + 1 < len(lines) else region[1]
            gap = following - line.end
            end = min(region[1], line.end + min(.45, max(0, gap - .04)))
            length = end - start
            if length > MAX_CLIP_SECONDS:
                break
            words = re.findall(r"\b\w+\b", line.text.lower())
            complete = line.text.endswith((".", "!"))
            # A full sentence can close an episode even when the next topic starts quickly.
            clean_next = offset + 1 == len(lines) or not DEPENDENT_OPENING.match(lines[offset + 1].text)
            if (length < 8 or not words or words[-1] in DANGLING or OPEN_ENDING.search(line.text)
                    or line.text.endswith("?") or gap < (.24 if complete and clean_next else 1.55)
                    or (region[1] - line.end < .35 and not complete)):
                continue
            text = " ".join(part.text for part in chosen)
            if len(text.split()) < 9:
                continue
            pacing = .012 * min(gap / 2.5, 1) + (.006 if complete else 0)
            desired = target or 30
            pacing -= .018 * min(abs(length - desired) / max(desired, 18), 1.5)
            opening = first.text if len(first.text.split()) >= 5 or len(chosen) == 1 else (
                first.text + " " + chosen[1].text
            )
            results.append(Candidate(round(start, 2), round(length, 2), text, pacing, line, opening))
    return results

def activity_at(sound, motion, second):
    a = sound[second] if 0 <= second < len(sound) else 0
    v = motion[second] if 0 <= second < len(motion) else 0
    return .44 * a + .46 * v + .10 * min(a, v)


def sustained_activity(sound, motion, start, end):
    strongest = nlargest(5, (activity_at(sound, motion, t) for t in range(round(start), round(end))))
    return sum(strongest) / max(1, len(strongest)) / 3


def rank_candidates(candidates, sound, motion, count, fast=False, strict_live=False, chat=()):
    if not candidates:
        return []
    references = reference_vectors()
    excerpts = []
    for candidate in candidates:
        words = candidate.text.split()
        excerpts.append(candidate.text if len(words) <= 68 else " ".join(words[:26] + words[-42:]))
    vectors = encode(excerpts, "passage: ")
    matches = vectors @ references.T
    routine = context_routine_vectors()
    routine_matches = vectors @ routine.T
    # Many candidate windows share starts or finishes. Embed each of those lines once.
    boundaries = list(dict.fromkeys(text for candidate in candidates for text in
                                   (candidate.opening or candidate.text, candidate.payoff.text)))
    boundary_indices = {text: i for i, text in enumerate(boundaries)}
    boundary_vectors = encode(boundaries, "passage: ")
    ending_matches = boundary_vectors @ references.T
    ending_routine = boundary_vectors @ routine.T
    opening_matches = boundary_vectors @ opening_reference_vectors().T
    positive_count = len(POSITIVE)
    ranked = []
    for index, candidate in enumerate(candidates):
        row = matches[index]
        theme = int(row[:positive_count].argmax())
        margin = float(row[theme] - max(row[positive_count:].max(), routine_matches[index].max()))
        ending_index = boundary_indices[candidate.payoff.text]
        outcome = ending_matches[ending_index]
        ending_margin = float(outcome[:positive_count].max() -
                              max(outcome[positive_count:].max(), ending_routine[ending_index].max()))
        opening = opening_matches[boundary_indices[candidate.opening or candidate.text]]
        opening_margin = float(opening[:2].max() - opening[2:].max())
        if (margin < (.006 if strict_live else -.008)
                or ending_margin < (0 if strict_live else -.018)):
            continue
        end = candidate.start + candidate.duration
        activity = sustained_activity(sound, motion, candidate.start, end)
        payoff = sustained_activity(sound, motion, max(candidate.start, candidate.payoff.start - 2), end)
        score = (.55 * margin + .30 * ending_margin + .15 * opening_margin + candidate.delivery
                 + (.031 if fast else .018) * (.38 * activity + .62 * payoff))
        reaction = peak_for(chat, max(candidate.start, candidate.payoff.start - 10), end)
        if reaction:
            # Only stories that passed both semantic checks reach this point.
            score += min(.012, .0015 * (reaction.reactions + reaction.viewers))
        ranked.append((score, index, theme))
    selected = []
    for score, index, theme in sorted(ranked, reverse=True):
        candidate = candidates[index]
        if any(min(candidate.start + candidate.duration, candidates[old].start + candidates[old].duration)
               - max(candidate.start, candidates[old].start) > .15
               or float(vectors[index] @ vectors[old]) > .955 for old, _, _ in selected):
            continue
        grade = round(max(0, min(100, 50 + 550 * score)))
        selected.append((index, theme, grade))
        if len(selected) == count:
            break
    return [
        Highlight(candidates[i].start, candidates[i].duration, POSITIVE[theme][0],
                  candidates[i].text, candidates[i].payoff, grade)
        for i, theme, grade in selected
    ]

@lru_cache(maxsize=1)
def context_routine_vectors():
    return encode(CONTEXT_ROUTINE, "query: ")


@lru_cache(maxsize=1)
def opening_reference_vectors():
    return encode(OPENING_REFERENCES, "query: ")


def find_highlights(path, ffmpeg, duration, sound, motion, length, count, progress,
                    complete=False, fast=False, regions=None, strict_live=False, phase=None, recognized=None, chat=()):
    if not any(sound):
        return None
    if phase:
        phase(3)
    progress("Подготавливаем локальные модели речи и текста…")
    try:
        model = speech_model()
        reference_vectors()
    except Exception as error:
        raise SpeechUnavailable(str(error)) from error
    target = None if length == "auto" else min(float(length), duration)
    if regions is None:
        regions = speech_regions(duration, sound, motion, complete, fast)
    candidates = []
    heard_speech = False
    wav = path.parent / "speech.wav"
    try:
        for index, (start, end) in enumerate(regions, 1):
            label = f"Распознаём речь · {index} из {len(regions)}"
            progress(label + "…")
            ffmpeg("-v", "error", "-y", "-ss", start, "-i", path, "-t", end - start,
                   "-vn", "-ac", 1, "-ar", 16000, "-c:a", "pcm_s16le", wav)
            def speech_progress(seconds):
                progress(f"{label} · {seconds} из {math.ceil(end - start)} с")
            lines = read_lines(model, wav, start, recognized=recognized, on_progress=speech_progress)
            heard_speech |= bool(lines)
            if complete:
                candidates.extend(story_candidates(lines, (start, end), target))
            else:
                candidates.extend(candidates_from(lines, (start, end), duration, target))
    finally:
        wav.unlink(missing_ok=True)
    if phase:
        phase(4)
    progress("Сравниваем сюжеты и убираем повторы…")
    if not heard_speech:
        return None
    return rank_candidates(list(dict.fromkeys(candidates)), sound, motion, count, fast, strict_live, chat)
