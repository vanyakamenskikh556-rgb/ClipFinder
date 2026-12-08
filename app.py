import array
import json
import math
import mimetypes
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import uuid
import webbrowser
from collections import deque
from contextlib import closing
from dataclasses import dataclass, replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import imageio_ffmpeg
from captions import STYLES, caption_placement, render_captions, transcribe
from content_review import rejected, review_clip
from editor import edit_segments, fit_content_box, footage_credits, render_edit
from framing import cached_track, framing_options, framing_source, motion_track, source_copy
from footage import MAX_FOOTAGE_BYTES, VIDEO_SUFFIXES, download_stock, normalize_footage, preset_footage, search_commons
from highlights import (
    ANALYSIS_SECONDS, MAX_CLIP_SECONDS, Highlight, SpeechUnavailable, activity_at, analysis_blocks, find_highlights,
)
from live import MAX_YOUTUBE_SESSION_BYTES, LiveSession, live_url, youtube_session_file
from runtime import media_binary, node_command, tool_command
from stacked import CAMERA_POSITIONS, LAYOUTS, find_camera_crop, stacked_composition
from visual import VisualUnavailable, shows_action

ROOT = Path(__file__).resolve().parent
SCRATCH = tempfile.TemporaryDirectory(prefix="clipfinder-")
CACHE = Path(SCRATCH.name)
BIN = CACHE / "bin"
BIN.mkdir()
FFMPEG = media_binary(imageio_ffmpeg.get_ffmpeg_exe(), BIN)
PORT = 8811
APP_PATH = "/ClipFinder"
API_VERSION = 17
MAX_BYTES = 4 * 1024**3
MAX_SECONDS = 6 * 3600
JOBS = {}
RECORDINGS = {}
LIVE_SESSIONS = {}
PRESETS = preset_footage(ROOT / "footage-presets")
FOOTAGE = {item["id"]: item for item in PRESETS}
STOCK = {}
EDIT_JOBS = {}
FOOTAGE_DIR = CACHE / "footage"
EDIT_DIR = CACHE / "edits"
FOOTAGE_DIR.mkdir()
EDIT_DIR.mkdir()
LOCK = threading.Lock()
WORKER = threading.Semaphore(1)
CAPTION_RENDERER = threading.Semaphore(1)
TRACK_WORKER = threading.Semaphore(1)

def run_ffmpeg(*args, cwd=None, diagnostics=False):
    result = subprocess.run(
        [str(FFMPEG), "-nostdin", "-hide_banner", *map(str, args)],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        timeout=3600, check=True, cwd=cwd,
    )
    return result.stderr if diagnostics else result.stdout

def source_url(value):
    url = urlsplit(value.strip())
    if url.scheme != "https" or url.netloc.lower() != url.hostname:
        raise ValueError("Вставь обычную HTTPS-ссылку на Twitch или YouTube.")
    host = url.hostname
    if host in {"twitch.tv", "www.twitch.tv", "m.twitch.tv"}:
        if not re.fullmatch(r"/videos/\d+/?", url.path):
            raise ValueError("Для Twitch вставь ссылку на запись вида twitch.tv/videos/123. Прямой эфир будет доступен для обработки после появления записи.")
    elif host in {"youtube.com", "www.youtube.com", "m.youtube.com"}:
        if url.path != "/watch" and not re.fullmatch(r"/(?:live|shorts)/[\w-]{11}/?", url.path):
            raise ValueError("Вставь ссылку на конкретное видео YouTube.")
    elif host == "youtu.be":
        if not re.fullmatch(r"/[\w-]{11}/?", url.path):
            raise ValueError("Проверь ссылку YouTube.")
    else:
        raise ValueError("Поддерживаются ссылки на видео YouTube и записи Twitch.")
    return url.geturl()

def download(url, folder):
    format_selector = "bv*[height<=720]+ba/b[height<=720]/b"
    if urlsplit(url).hostname in {"twitch.tv", "www.twitch.tv", "m.twitch.tv"}:
        format_selector = f"b[height<=720][filesize_approx<={MAX_BYTES}]/b[height<=480][filesize_approx<=?{MAX_BYTES}]"
    cmd = [
        *tool_command("yt_dlp"), "--ignore-config", "--no-playlist",
        "--no-progress", "--socket-timeout", "20", "--retries", "2",
        "--cache-dir", str(CACHE / "yt-dlp"),
        "--ffmpeg-location", str(BIN), "--max-filesize", str(MAX_BYTES),
        "--match-filter", f"!is_live & duration <= {MAX_SECONDS}",
        "-f", format_selector, "--merge-output-format", "mp4",
        "--print", "after_move:filepath", "-o", str(folder / "source.%(ext)s"),
    ]
    node = node_command()
    if node:
        cmd.extend(["--js-runtimes", f"node:{node}"])
    result = subprocess.run(cmd + ["--", url], capture_output=True, encoding="utf-8", errors="replace", timeout=3600)
    lines = result.stdout.strip().splitlines()
    path = Path(lines[-1]) if lines else None
    if result.returncode or not path or path.parent != folder or not path.is_file():
        details = result.stderr.strip().splitlines()
        tail = details[-1][:350] if details else ""
        raise ValueError("Не удалось получить запись. Проверь доступность видео. Прототип принимает завершённые записи до 6 часов. " + tail)
    return path

def media_info(path):
    with closing(imageio_ffmpeg.read_frames(str(path))) as frames:
        return next(frames)

def duration_of(path):
    return float(media_info(path).get("duration") or 0)

def audio_signal(path, rate=1):
    pcm = path.parent / "analysis.pcm"
    try:
        run_ffmpeg("-v", "error", "-y", "-i", path, "-vn", "-ac", 1,
                   "-ar", 4000, "-f", "s16le", pcm)
        strengths = []
        with pcm.open("rb") as stream:
            while chunk := stream.read(8000 // rate):
                samples = array.array("h")
                samples.frombytes(chunk)
                if sys.byteorder != "little":
                    samples.byteswap()
                strengths.append(math.sqrt(sum(x * x for x in samples) / len(samples)))
        return strengths
    except subprocess.CalledProcessError:
        return []
    finally:
        pcm.unlink(missing_ok=True)

def motion_signal(path, rate=1):
    frames = run_ffmpeg("-v", "error", "-threads", 2, "-i", path, "-an",
                        "-vf", f"fps={rate},scale=32:18,format=gray", "-threads", 1, "-f", "rawvideo", "-")
    size = 32 * 18
    changes = [0.0]
    for i in range(size, len(frames), size):
        previous = frames[i-size:i]
        current = frames[i:i+size]
        changes.append(sum(abs(a-b) for a, b in zip(previous, current)) / size)
    return changes

def peaks(values, floor):
    if not values:
        return []
    baseline = statistics.median(values)
    upper = sorted(values)[min(len(values) - 1, int(len(values) * 0.95))]
    spread = max(upper - baseline, floor)
    return [min(3, max(0, (value - baseline) / spread)) for value in values]

def video_filter(layout, fit_box=None):
    if layout == "fill":
        return "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1"
    foreground = (f"scale={fit_box[2]}:{fit_box[3]}" if fit_box else
                  "scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2")
    return (
        "split=2[base][fg];"
        "[base]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,"
        "boxblur=12:2,scale=1080:1920,setsar=1[bg];"
        f"[fg]{foreground},setsar=1[front];"
        "[bg][front]overlay=(W-w)/2:(H-h)/2"
    )

def export_filter(path, start, end, layout, camera_position, geometry=None):
    size = media_info(path)["size"]
    crop = find_camera_crop(path, start, end, size, camera_position, run_ffmpeg) if layout == "stack" else None
    if geometry is not None:
        w, h = size
        geometry.update(screen=(0, 0, w // 2 * 2, h // 2 * 2), camera=None, original=True)
        if crop:
            w, h, x, y = crop
            geometry["camera"] = (x, y, w, h)
    if crop:
        return stacked_composition(crop), False
    if layout == "stack":
        return video_filter("fill"), True
    box = fit_content_box(size) if layout == "fit" else None
    return video_filter(layout, box), False

ENCODING = (
    "-c:v", "libx264", "-threads", 4, "-preset", "veryfast", "-crf", 22,
    "-pix_fmt", "yuv420p", "-r", 30, "-c:a", "aac", "-movflags", "+faststart",
)

def render(path, target, start, duration, layout, camera_position="auto", *, live=False, geometry=None):
    duration = min(duration, MAX_CLIP_SECONDS)
    filters, fallback = export_filter(path, start, start + duration, layout, camera_position, geometry)
    # Seeking inside the live MPEG-TS buffer can land on the next keyframe.
    # Decode up to the requested point so the audio and video start together.
    source = ("-i", path, "-ss", start) if live else ("-ss", start, "-i", path)
    run_ffmpeg("-v", "error", "-y", "-threads", 2, *source, "-t", duration,
               "-filter_threads", 2, "-filter_complex_threads", 2, "-vf", filters,
               "-map", "0:v:0", "-map", "0:a:0?", *ENCODING, target)
    return fallback

def activity_highlights(duration, sound, motion, regions, target, count):
    scores = [activity_at(sound, motion, i) for i in range(math.ceil(duration))]
    events = {}
    for start, end in regions or [(0, duration)]:
        first, last = math.ceil(start), min(len(scores), math.floor(end))
        active = [i for i in range(first, last) if scores[i] >= .32]
        groups = []
        for tick in active:
            if not groups or tick - groups[-1][-1] > 3:
                groups.append([])
            groups[-1].append(tick)
        for group in groups:
            left, right = group[0], group[-1]
            if left < first + 2 or right >= last - 2:
                continue
            motion_peak = max((motion[i] for i in group if i < len(motion)), default=0)
            if motion_peak < .45:
                continue
            start_at, end_at = left - 2, min(duration, right + 1.5)
            if end_at - start_at > MAX_CLIP_SECONDS:
                focus = max(group, key=scores.__getitem__)
                start_at = min(max(start_at, focus - MAX_CLIP_SECONDS * .65), end_at - MAX_CLIP_SECONDS)
                end_at = start_at + MAX_CLIP_SECONDS
            length = end_at - start_at
            if length < 7:
                continue
            # A distinct visual beat inside the window is stronger evidence than volume alone.
            score = statistics.mean(sorted((scores[i] for i in group), reverse=True)[:5])
            score += .14 * min(motion_peak, 2)
            if target != "auto":
                score -= .08 * min(abs(length - target) / target, 1)
            events[(start_at, length)] = score
    return [Highlight(*event, "Игровое действие", "", None, round(min(100, 25 + events[event] * 38)))
            for event in sorted(events, key=events.__getitem__, reverse=True)[:count]]


def find_moments(path, duration, audio, motion, options, count, progress, regions=None, *, live=False):
    sound, picture = peaks(audio, 100), peaks(motion, 2)
    target = options.get("custom_seconds", options["length"])
    picks = find_highlights(path, run_ffmpeg, duration, sound, picture, target, count, progress,
                            complete=True, fast=options.get("mode") == "fast", regions=regions,
                            strict_live=live, phase=options.get("progress_stage"))
    if picks is not None:
        return picks
    if stage := options.get("progress_stage"):
        stage(4)
        progress("Ищем события по звуку и кадру…")
    return activity_highlights(duration, sound, picture, regions, target, count)


def overlaps(pick, spans):
    return any(min(pick.start + pick.duration, end) - max(pick.start, start) > .25
               for start, end in spans)


def export_span(pick, duration, custom_seconds):
    if custom_seconds is None:
        return pick
    length = min(custom_seconds, duration)
    desired_start = pick.start + pick.duration - length
    start = max(0, min(desired_start, duration - length))
    quote = pick.text if start <= pick.start + .05 else ""
    return replace(pick, start=round(start, 2), duration=length, text=quote)


def validate_length(options):
    length = options.get("length")
    if length == "custom":
        seconds = options.get("custom_seconds")
        if type(seconds) is not int or not 1 <= seconds <= MAX_CLIP_SECONDS:
            raise ValueError("Укажи длительность от 1 до 120 секунд.")
    elif length in ("auto", 15, 20, 25, 30):
        options.pop("custom_seconds", None)
    else:
        raise ValueError("Выбери длительность клипа.")


def validate_review_options(options):
    score = options.get("min_score", 50)
    if type(score) is not int or not 0 <= score <= 100:
        raise ValueError("Минимальная оценка должна быть от 0 до 100.")
    for key in ("exclude_profanity", "exclude_adult"):
        if type(options.get(key, False)) is not bool:
            raise ValueError("Проверь настройки фильтров.")
    options["min_score"] = score


def checked_export(path, target, output, options, progress, *, live=False):
    if output.score < options.get("min_score", 50):
        return None
    progress(f"Оценка {output.score}/100 · проверяем кадр…")
    if not shows_action(path, run_ffmpeg, output.start, output.start + output.duration,
                        has_dialogue=bool(output.payoff), allow_screen_demo=live):
        return None
    if stage := options.get("progress_stage"):
        stage(5)
        progress(f"Оценка {output.score}/100 · собираем клип…")
    geometry = {}
    fallback = render(path, target, output.start, output.duration, options["layout"],
                      options.get("camera_position", "auto"), live=live, geometry=geometry)
    progress(f"Оценка {output.score}/100 · проверяем мат и 18+…")
    info = media_info(target)
    review = review_clip(target, run_ffmpeg, output.duration, bool(info.get("audio_codec")))
    if rejected(review, options):
        target.unlink(missing_ok=True)
        return None
    progress(f"Оценка {output.score}/100 · сохраняем исходный кадр для монтажа…")
    original = source_copy(target)
    seek = ("-i", path, "-ss", output.start) if live else ("-ss", output.start, "-i", path)
    try:
        # Keep only the selected clip, with source geometry and accurate starting frames.
        run_ffmpeg("-v", "error", "-threads", 2, *seek, "-t", output.duration,
                   "-map", "0:v:0", "-map", "0:a:0?", "-vf", "crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0,setsar=1",
                   *ENCODING, original)
        original.with_suffix(".json").write_text(json.dumps(geometry))
    except (OSError, subprocess.SubprocessError) as error:
        original.unlink(missing_ok=True)
        print(f"Clip framing source unavailable: {error}", file=sys.stderr, flush=True)
    return fallback, review


def make_live_clip(path, target, options, excluded):
    report = options.get("progress", lambda _: None)
    report("Ждём запуска анализа…")
    with WORKER:
        info = media_info(path)
        duration = float(info.get("duration") or 0)
        if duration < 12:
            report("Для анализа нужно хотя бы 12 секунд видео.")
            return None
        if stage := options.get("progress_stage"):
            stage(2)
        report("Проверяем звук и изменения в кадре…")
        sound = peaks(audio_signal(path), 100)
        picture = peaks(motion_signal(path), 2)
        window = [(0, duration)]
        target_length = options.get("custom_seconds", options["length"])
        attempted = set()
        checked_count = 0

        def candidates():
            if options.get("mode") != "fast":
                try:
                    semantic = find_highlights(
                        path, run_ffmpeg, duration, sound, picture,
                        target_length, 12, report, complete=True, regions=window,
                        strict_live=True, phase=options.get("progress_stage"),
                    )
                except SpeechUnavailable:
                    report("Распознавание речи недоступно. Ищем моменты по звуку и кадру…")
                else:
                    yield from semantic or []
            if stage := options.get("progress_stage"):
                stage(4)
            report("Ищем яркие моменты по звуку и движению в кадре…")
            yield from activity_highlights(duration, sound, picture,
                                           window, target_length, 12)

        for pick in candidates():
            output = export_span(pick, duration, options.get("custom_seconds"))
            if output.score < options.get("min_score", 50) or overlaps(output, excluded):
                continue
            bounds = (output.start, output.start + output.duration)
            if bounds in attempted:
                continue
            attempted.add(bounds)
            checked_count += 1
            checked = checked_export(path, target, output, options, report, live=True)
            if checked is None:
                continue
            fallback, review = checked
            return (output.start, round(output.duration, 2), output.reason, output.text,
                    output.start + output.duration, fallback,
                    fit_content_box(info["size"]) if options["layout"] == "fit" else None,
                    {"score": output.score, **review})
        if checked_count:
            report(f"Проверено моментов: {checked_count}. Ни один не прошёл проверку кадра и фильтры.")
        else:
            report("В этом блоке нет новых моментов с выбранной минимальной оценкой.")
        return None


def update(job, **fields):
    with LOCK:
        job.update(fields)


@dataclass
class Recording:
    path: Path
    layout: str
    count: int
    picks: deque[Highlight]
    options: dict
    duration: float = 0
    custom_seconds: int | None = None

    @property
    def has_more(self):
        return bool(self.picks)


def render_batch(job, recording):
    with WORKER:
        write_recording_batch(job, recording)


def write_recording_batch(job, recording):
    clips = list(job["clips"])
    previous_count = len(clips)
    try:
        # Keep work per request bounded, even if a long VOD contains mostly menus.
        for _ in range(20):
            if not recording.picks or len(clips) - previous_count == recording.count:
                break
            pick = recording.picks[0]
            output = export_span(pick, recording.duration, recording.custom_seconds)
            if overlaps(output, ((clip["start"], clip["start"] + clip["length"]) for clip in clips)):
                recording.picks.popleft()
                continue
            name = f"clip-{len(clips) + 1}.mp4"
            checked = checked_export(recording.path, recording.path.parent / name, output, recording.options,
                                     lambda status: update(job, status=status))
            if checked is not None:
                fallback, review = checked
                clips.append(dict(start=output.start, length=output.duration, reason=output.reason,
                                  quote=output.text, score=output.score, **review, name=name,
                                  camera_fallback=fallback, layout=recording.layout,
                                  fit_box=(fit_content_box(media_info(recording.path)["size"])
                                           if recording.layout == "fit" else None)))
                update(job, clips=list(clips))
            recording.picks.popleft()
        if len(clips) > previous_count:
            status = "Нарезка готова"
        else:
            status = "В проверенных блоках нет новых клипов, прошедших оценку и фильтры."
        update(job, state="done", status=status, has_more=recording.has_more)
        if not recording.has_more:
            recording.path.unlink(missing_ok=True)
            with LOCK:
                RECORDINGS.pop(job["id"], None)
    except VisualUnavailable as error:
        update(job, state="error", status=str(error), has_more=recording.has_more)
    except SpeechUnavailable:
        update(job, state="error", status="Модели речи недоступны. Проверь интернет для первой загрузки.",
               has_more=recording.has_more)
    except Exception as error:
        print(f"Clip export failed: {error}", file=sys.stderr, flush=True)
        update(job, state="error", status="Не удалось собрать клип.", has_more=recording.has_more)


def process(job, folder, options, path=None):
    with WORKER:
        try:
            if path is None:
                update(job, status="Получаем видео по ссылке…")
                path = download(options["url"], folder)
            update(job, status="Ищем изменения в звуке и кадре…")
            duration = duration_of(path)
            if not 15 <= duration <= MAX_SECONDS:
                raise ValueError("Выбери запись длительностью от 15 секунд до 6 часов.")
            audio, motion = audio_signal(path), motion_signal(path)
            remaining = deque(analysis_blocks(duration))
            block_count = len(remaining)
            processed_blocks = 0

            def search(regions):
                nonlocal processed_blocks
                first = processed_blocks + 1
                last = processed_blocks + len(regions)
                batch = str(first) if first == last else f"{first}–{last}"
                picks = find_moments(path, duration, audio, motion, options, 120,
                                     lambda status: update(job, status=f"Блоки {batch} из {block_count} · {status}"),
                                     regions)
                processed_blocks = last
                return picks

            picks = []
            while remaining:
                regions = [remaining.popleft() for _ in range(min(2, len(remaining)))]
                picks.extend(search(regions))
            picks.sort(key=lambda pick: (-pick.score, pick.start))
            recording = Recording(path, options["layout"], options["count"], deque(picks),
                                  options, duration, options.get("custom_seconds"))
            with LOCK:
                RECORDINGS[job["id"]] = recording
        except (ValueError, SpeechUnavailable) as error:
            status = str(error) if isinstance(error, ValueError) else "Модели речи недоступны. Проверь интернет для первой загрузки."
            update(job, state="error", status=status, has_more=False)
            shutil.rmtree(folder, ignore_errors=True)
            return
        except Exception as error:
            print(f"Processing error: {error}", file=sys.stderr, flush=True)
            update(job, state="error", status="Не удалось обработать запись.", has_more=False)
            shutil.rmtree(folder, ignore_errors=True)
            return
        write_recording_batch(job, recording)


def publish_caption(job, name, state, message, result=None):
    with LOCK:
        batch = job["caption_batch"]
        items = dict(batch["items"])
        items[name] = dict(state=state, message=message)
        job["caption_batch"] = dict(batch, items=items)
        if result:
            results = dict(job.get("caption_results", {}))
            results[name] = dict(results.get(name, {}), **{batch["style"]: result})
            job["caption_results"] = results


def caption_clips(job, names, style):
    folder = CACHE / job["id"]
    try:
        for name in names:
            source = folder / name
            result = f"{source.stem}-sub-{style}.mp4"
            target = folder / result
            try:
                if not target.is_file():
                    info = media_info(source)
                    if not info.get("audio_codec"):
                        raise ValueError("У клипа нет звуковой дорожки.")
                    directory = folder / "captions" / source.stem
                    directory.mkdir(parents=True, exist_ok=True)
                    if not (directory / "words.json").is_file():
                        publish_caption(job, name, "running", "Распознаём речь…")
                    words = transcribe(source, info["duration"], directory, run_ffmpeg, WORKER)
                    if not words:
                        raise ValueError("В клипе не удалось распознать речь.")
                    publish_caption(job, name, "running", "Наносим субтитры…")
                    with CAPTION_RENDERER:
                        render_captions(source, target, directory, words, style, run_ffmpeg)
                publish_caption(job, name, "done", "Субтитры готовы.", result)
            except ValueError as error:
                publish_caption(job, name, "error", str(error))
            except Exception as error:
                print(f"Caption export failed for {name}: {error}", file=sys.stderr, flush=True)
                publish_caption(job, name, "error", "Не удалось создать субтитры для этого клипа.")
    finally:
        with LOCK:
            job["caption_batch"] = dict(job["caption_batch"], busy=False)


def public_asset(item):
    return {key: value for key, value in item.items() if key not in ("path", "thumbnail_path", "url")}


def export_edit(job, source, duration, segments, assets, style, placement, fit_box=None, framing=None):
    try:
        words = []
        warning = ""
        if style != "none":
            update(job, status="Распознаём речь для субтитров…")
            if media_info(source).get("audio_codec"):
                directory = source.parent / "captions" / source.stem
                directory.mkdir(parents=True, exist_ok=True)
                words = transcribe(source, duration, directory, run_ffmpeg, WORKER)
            if placement:
                words = placement.select_words(words)
            if not words:
                warning = "На выбранном участке нет распознанной речи." if placement else "Речь в клипе не распознана."
                if not segments and not framing:
                    raise ValueError(warning)
        update(job, status="Собираем видео…")
        target = EDIT_DIR / (job["id"] + ".mp4")
        fps = None
        if segments:
            files = [source, *(assets[key]["path"] for key in {item["asset"] for item in segments})]
            fps = min(60, max(float(media_info(path).get("fps") or 30) for path in files))
        with CAPTION_RENDERER:
            render_edit(source, target, duration, segments, assets, words, style, run_ffmpeg, placement, fps, fit_box, framing)
        update(job, state="done", status="Монтаж готов.", warning=warning)
    except ValueError as error:
        update(job, state="error", status=str(error))
    except Exception as error:
        print(f"Edit export failed: {error}", file=sys.stderr, flush=True)
        update(job, state="error", status="Не удалось собрать видео.")


class Handler(BaseHTTPRequestHandler):
    def json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def permitted_origin(self):
        host = self.headers.get("Host", "").lower()
        origin = self.headers.get("Origin")
        allowed = {f"{name}:{self.server.server_port}"
                   for name in ("127.0.0.1", "localhost", "clipfinder.localhost")}
        return host in allowed and origin in (None, f"http://{host}")

    def do_POST(self):
        if not self.permitted_origin() or self.headers.get("X-ClipFinder") != "1":
            return self.json({"error": "Недопустимый запрос"}, 403)
        route = urlsplit(self.path).path
        if route in ("/api/footage/upload", "/api/footage/import"):
            return self.add_footage(route.endswith("/upload"))
        if route == "/api/framing":
            return self.analyze_framing()
        if route == "/api/edits":
            return self.start_edit()
        if route == "/api/live":
            return self.start_live()
        action = re.fullmatch(r"/api/live/([a-f0-9]{32})/(clip|more|stop)", route)
        if action:
            return self.live_action(*action.groups())
        more = re.fullmatch(r"/api/jobs/([a-f0-9]{32})/more", route)
        if more:
            return self.more_recording(more[1])
        captions = re.fullmatch(r"/api/jobs/([a-f0-9]{32})/captions", route)
        if captions:
            return self.start_captions(captions[1])
        if route != "/api/jobs":
            return self.json({"error": "Страница не найдена"}, 404)
        folder = None
        try:
            size = int(self.headers.get("Content-Length", "-1"))
            options = json.loads(self.headers.get("X-Clip-Options", "{}"))
            if not isinstance(options, dict) or not 0 <= size <= MAX_BYTES:
                raise ValueError("Файл должен быть не больше 4 ГБ.")
            source = options.get("source")
            if source not in ("url", "file"):
                raise ValueError("Выбери источник видео.")
            validate_length(options)
            validate_review_options(options)
            if options.get("count") not in (1, 3, 5):
                raise ValueError("Выбери количество клипов.")
            if options.get("layout") not in LAYOUTS or options.get("camera_position", "auto") not in (
                "auto", *CAMERA_POSITIONS
            ):
                raise ValueError("Проверь кадрирование.")
            if options.get("mode", "semantic") not in ("semantic", "fast"):
                raise ValueError("Проверь режим поиска.")
            options.setdefault("mode", "semantic")
            if source == "url":
                options["url"] = source_url(options.get("url", ""))
            if (source == "file") != (size > 0):
                raise ValueError("Выбери файл видео.")
            job_id = uuid.uuid4().hex
            folder = CACHE / job_id
            folder.mkdir()
            path = None
            if source == "file":
                path = folder / "upload"
                with path.open("wb") as file:
                    remaining = size
                    while remaining:
                        chunk = self.rfile.read(min(remaining, 1024 * 1024))
                        if not chunk:
                            raise ValueError("Файл передан не полностью.")
                        file.write(chunk)
                        remaining -= len(chunk)
            job = dict(id=job_id, state="running", status="В очереди…", clips=[])
            with LOCK:
                JOBS[job_id] = job
            threading.Thread(target=process, args=(job, folder, options, path), daemon=True).start()
        except (ValueError, TypeError, AttributeError) as error:
            if folder:
                shutil.rmtree(folder, ignore_errors=True)
            return self.json({"error": str(error)}, 400)
        return self.json({"id": job_id}, 202)

    def more_recording(self, job_id):
        error = ""
        with LOCK:
            job = JOBS.get(job_id)
            recording = RECORDINGS.get(job_id)
            if job and job["state"] == "running":
                error = "Дождись завершения текущей подборки."
            elif not recording or not recording.has_more:
                error = "Других кандидатов в проверенных участках не осталось."
            else:
                job.update(state="running", status="Проверяем следующие моменты…", has_more=False)
        if error:
            return self.json({"error": error}, 409)
        threading.Thread(target=render_batch, args=(job, recording), daemon=True).start()
        return self.json({"id": job_id}, 202)

    def add_footage(self, upload):
        try:
            options = json.loads(self.headers.get("X-Clip-Options", "{}"))
            size = int(self.headers.get("Content-Length", "0"))
            if upload:
                filename = Path(options.get("name", "")).name
                if Path(filename).suffix.lower() not in VIDEO_SUFFIXES or not 0 < size <= MAX_FOOTAGE_BYTES:
                    raise ValueError("Выбери видеофайл до 100 МБ.")
                asset = dict(id=uuid.uuid4().hex, title=filename)
            else:
                key = options.get("id")
                with LOCK:
                    asset = STOCK.get(key) if isinstance(key, str) else None
                if not asset or size != 0:
                    raise ValueError("Снова выбери футаж из результатов поиска.")
            studio = upload and options.get("studio") is True
            target = FOOTAGE_DIR / (asset["id"] + ".mp4")
            with tempfile.TemporaryDirectory(dir=FOOTAGE_DIR) as work:
                incoming = Path(work) / ("source" + (Path(filename).suffix.lower() if upload else ".video"))
                if upload:
                    with incoming.open("wb") as stream:
                        remaining = size
                        while remaining:
                            chunk = self.rfile.read(min(remaining, 1024 * 1024))
                            if not chunk:
                                raise ValueError("Файл передан не полностью.")
                            stream.write(chunk)
                            remaining -= len(chunk)
                elif not target.is_file():
                    download_stock(asset, incoming)
                with CAPTION_RENDERER:
                    if not target.is_file():
                        temporary = Path(work) / "ready.mp4"
                        from_studio = studio and incoming.suffix == ".mp4"
                        normalize_footage(incoming, temporary, run_ffmpeg, from_studio=from_studio)
                        temporary.replace(target)
            duration = duration_of(target)
            if duration <= 0:
                raise ValueError("У футажа нет видеодорожки.")
            item = dict(asset, path=target, duration=duration, video=f"/api/footage/{asset['id']}.mp4")
            if studio:
                item["studio"] = True
            with LOCK:
                FOOTAGE[asset["id"]] = item
        except (ValueError, TypeError, AttributeError) as error:
            return self.json({"error": str(error)}, 400)
        except (OSError, subprocess.SubprocessError) as error:
            print(f"Footage import failed: {error}", file=sys.stderr, flush=True)
            return self.json({"error": "Не удалось открыть футаж. Попробуй другое видео."}, 400)
        return self.json(public_asset(item), 201)

    def editor_clip(self, job_id, name):
        if not isinstance(job_id, str) or not re.fullmatch(r"[a-f0-9]{32}", job_id):
            raise ValueError("Выбери готовый клип.")
        with LOCK:
            job = JOBS.get(job_id, {})
            clip = next((clip for clip in job.get("clips", []) if clip["name"] == name), None)
        if clip is None:
            raise ValueError("Выбери готовый клип.")
        return clip, CACHE / job_id / clip["name"]

    def analyze_framing(self):
        try:
            options = json.loads(self.headers.get("X-Clip-Options", "{}"))
            clip, path = self.editor_clip(options.get("job"), options.get("clip"))
            source, geometry = framing_source(clip, path)
            cache = cached_track(source, path)
            with TRACK_WORKER:
                if cache.exists():
                    points = json.loads(cache.read_text())
                else:
                    points = motion_track(source, geometry, min(duration_of(path), MAX_CLIP_SECONDS), run_ffmpeg)
                    pending = cache.with_suffix(".tmp")
                    pending.write_text(json.dumps(points))
                    pending.replace(cache)
        except (ValueError, AttributeError, OSError, subprocess.SubprocessError) as error:
            print(f"Framing analysis failed: {error}", file=sys.stderr, flush=True)
            return self.json({"error": "Не удалось проанализировать движение. Доступно ручное кадрирование."}, 400)
        return self.json({"points": points})

    def start_edit(self):
        try:
            options = json.loads(self.headers.get("X-Clip-Options", "{}"))
            job_id, name = options.get("job"), options.get("clip")
            style = options.get("style", "none")
            if (not isinstance(job_id, str) or not re.fullmatch(r"[a-f0-9]{32}", job_id)
                    or not isinstance(name, str) or not isinstance(style, str)
                    or style not in ("none", *STYLES) or int(self.headers.get("Content-Length", "0")) != 0):
                raise ValueError("Проверь настройки редактора.")
            clip, source = self.editor_clip(job_id, name)
            with LOCK:
                assets = FOOTAGE.copy()
                recording = RECORDINGS.get(job_id)
            duration = min(duration_of(source), MAX_CLIP_SECONDS)
            stacked = clip.get("layout") == "stack" and not clip.get("camera_fallback")
            segments = edit_segments(options.get("segments", []), assets, duration, stacked)
            fit_box = clip.get("fit_box")
            if not fit_box and recording and clip.get("layout") == "fit" and any(
                item["mode"] == "below" for item in segments
            ):
                fit_box = fit_content_box(media_info(recording.path)["size"])
            placement = caption_placement(options.get("captions"), duration) if style != "none" else None
            framing = None
            if options.get("framing") is not None:
                original, geometry = framing_source(clip, source)
                settings = framing_options(options["framing"], geometry)
                points = []
                if settings["follow"]:
                    track_path = cached_track(original, source)
                    if not track_path.is_file() or not (points := json.loads(track_path.read_text())):
                        raise ValueError("Сначала запусти автонаведение в редакторе.")
                framing = original, geometry, settings, points
                fit_box = None
            if not segments and style == "none" and not framing:
                raise ValueError("Настрой кадр, добавь футаж или выбери субтитры.")
        except (ValueError, AttributeError, OSError) as error:
            return self.json({"error": str(error)}, 400)
        edit_id = uuid.uuid4().hex
        edit = dict(id=edit_id, state="running", status="Монтаж в очереди…",
                    credits=footage_credits(segments, assets))
        with LOCK:
            EDIT_JOBS[edit_id] = edit
        threading.Thread(target=export_edit, args=(edit, source, duration, segments, assets, style, placement, fit_box, framing),
                         daemon=True).start()
        return self.json({"id": edit_id}, 202)

    def start_captions(self, job_id):
        try:
            options = json.loads(self.headers.get("X-Clip-Options", "{}"))
            names, style = options.get("clips"), options.get("style")
            if not isinstance(style, str) or style not in STYLES:
                raise ValueError("Выбери стиль субтитров.")
            if not isinstance(names, list) or not names or not all(isinstance(name, str) for name in names):
                raise ValueError("Выбери один или несколько готовых клипов.")
            names = list(dict.fromkeys(names))
            if int(self.headers.get("Content-Length", "0")) != 0:
                raise ValueError("Запрос субтитров использует готовые клипы.")
        except (ValueError, AttributeError) as error:
            return self.json({"error": str(error)}, 400)
        with LOCK:
            job = JOBS.get(job_id)
            if not job or not set(names) <= {clip["name"] for clip in job["clips"]}:
                error = "Выбранный клип недоступен."
            elif job["state"] == "running" and job_id not in LIVE_SESSIONS:
                error = "Дождись завершения текущей подборки клипов."
            elif job.get("caption_batch", {}).get("busy"):
                error = "Дождись завершения текущей генерации субтитров."
            else:
                error = None
                job["caption_batch"] = dict(style=style, busy=True, items={
                    name: dict(state="queued", message="В очереди на субтитры…") for name in names
                })
        if error:
            return self.json({"error": error}, 409)
        threading.Thread(target=caption_clips, args=(job, names, style), daemon=True).start()
        return self.json({"id": job_id}, 202)

    def start_live(self):
        try:
            options = json.loads(self.headers.get("X-Clip-Options", "{}"))
            if not isinstance(options, dict):
                raise ValueError("Выбери длительность клипа.")
            validate_length(options)
            validate_review_options(options)
            if (options.get("mode") not in ("fast", "semantic") or options.get("layout") not in LAYOUTS
                    or options.get("camera_position", "auto") not in ("auto", *CAMERA_POSITIONS)):
                raise ValueError("Проверь настройки нарезки.")
            options["demo"] = options.get("demo") is True
            options["auto"] = options.get("auto", True) is True
            if not options["demo"]:
                options["url"] = live_url(options.get("url", ""))
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 <= size <= MAX_YOUTUBE_SESSION_BYTES:
                raise ValueError("Выбери файл cookies.txt размером до 64 КБ.")
            youtube_session = None
            if size:
                if options["demo"] or urlsplit(options["url"]).hostname != "www.youtube.com":
                    raise ValueError("Файл сессии можно использовать только для эфира YouTube.")
                payload = self.rfile.read(size)
                if len(payload) != size:
                    raise ValueError("Файл сессии передан не полностью.")
                youtube_session = youtube_session_file(payload)
        except (ValueError, AttributeError) as error:
            return self.json({"error": str(error)}, 400)
        with LOCK:
            active = next((key for key, session in LIVE_SESSIONS.items()
                           if not session.finished.is_set()), None)
            if not active:
                job_id = uuid.uuid4().hex
                folder = CACHE / job_id
                folder.mkdir()
                job = dict(id=job_id, state="connecting", busy=False, buffer=0, clips=[],
                           status="Подключаемся к эфиру…", clip_status="", length=options["length"],
                           min_buffer=max(15, options.get("custom_seconds", 15)),
                           block_length=ANALYSIS_SECONDS, capture_block=1, capture_seconds=0,
                           analysis_stage=0, analysis_block=None)
                session = LiveSession(folder, FFMPEG, ROOT / "demo.m4a", options,
                                      lambda **fields: update(job, **fields), make_live_clip, youtube_session)
                JOBS[job_id] = job
                LIVE_SESSIONS[job_id] = session
        if active:
            return self.json({"id": active}, 200)
        threading.Thread(target=session.run, daemon=True).start()
        return self.json({"id": job_id}, 202)

    def live_action(self, job_id, action):
        with LOCK:
            session = LIVE_SESSIONS.get(job_id)
            job = JOBS.get(job_id)
        if not session:
            return self.json({"error": "Эфир не найден."}, 404)
        try:
            if action == "stop":
                session.stop_requested.set()
                if job["state"] in ("running", "connecting"):
                    update(job, state="stopping", status="Останавливаем захват…")
            else:
                session.queue_clip(action)
        except ValueError as error:
            return self.json({"error": str(error)}, 409)
        return self.json({"ok": True}, 202)

    def send_file(self, file, download=False):
        if not file.is_file():
            return self.send_error(404)
        size = file.stat().st_size
        range_header = self.headers.get("Range")
        start, end = 0, size - 1
        if range_header:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header)
            if not match or not any(match.groups()):
                return self.send_error(416)
            first, last = match.groups()
            start = int(first) if first else max(0, size - int(last))
            end = min(end, int(last)) if first and last else end
            if start > end:
                return self.send_error(416)
        self.send_response(206 if range_header else 200)
        self.send_header("Content-Type", mimetypes.guess_type(file.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        if file.suffix in (".html", ".js", ".css"):
            self.send_header("Cache-Control", "no-store")
        if file.name == "ball_escape_studio_v4.html":
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
                             "media-src blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'")
        if range_header:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="{file.name}"')
        self.end_headers()
        with file.open("rb") as stream:
            stream.seek(start)
            remaining = end - start + 1
            try:
                while remaining:
                    data = stream.read(min(remaining, 256 * 1024))
                    if not data:
                        break
                    self.wfile.write(data)
                    remaining -= len(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def do_GET(self):
        if not self.permitted_origin():
            return self.send_error(403)
        url = urlsplit(self.path)
        pages = {"/": "index.html", APP_PATH: "index.html", "/live": "live.html",
                 APP_PATH + "/live": "live.html", "/style.css": "style.css",
                 "/clip-card.js": "clip-card.js", "/editor.js": "editor.js",
                 APP_PATH + "/studio": "ball_escape_studio_v4.html"}
        if url.path in pages:
            return self.send_file(ROOT / pages[url.path])
        if url.path == "/api/version":
            return self.json({"version": API_VERSION, "youtube_session": True})
        if url.path == "/api/footage/presets":
            return self.json({"items": [public_asset(item) for item in PRESETS]})
        if url.path == "/api/footage/search":
            try:
                items = search_commons(parse_qs(url.query).get("q", [""])[0])
            except ValueError as error:
                return self.json({"error": str(error)}, 400)
            except OSError:
                return self.json({"error": "Каталог Wikimedia сейчас недоступен. Можно загрузить свой файл."}, 502)
            with LOCK:
                STOCK.update({item["id"]: item for item in items})
            return self.json({"items": [public_asset(item) for item in items]})
        footage = re.fullmatch(r"/api/footage/([a-f0-9]{32})\.(mp4|jpg)", url.path)
        if footage:
            with LOCK:
                asset = FOOTAGE.get(footage[1])
            file = (asset or {}).get("path" if footage[2] == "mp4" else "thumbnail_path")
            return self.send_file(file) if file else self.send_error(404)
        edited = re.fullmatch(r"/api/edits/([a-f0-9]{32})(/video)?", url.path)
        if edited:
            with LOCK:
                edit = EDIT_JOBS.get(edited[1], {}).copy()
            if not edit:
                return self.send_error(404)
            if edited[2]:
                if edit["state"] != "done":
                    return self.send_error(404)
                return self.send_file(EDIT_DIR / (edited[1] + ".mp4"), url.query == "download=1")
            return self.json(edit)
        if url.path == "/api/live":
            with LOCK:
                active = next((key for key, session in LIVE_SESSIONS.items()
                               if not session.finished.is_set()), None)
            return self.json({"id": active})
        framing_route = re.fullmatch(r"/api/jobs/([a-f0-9]{32})/((?:clip-[1-9]\d*|live-\d{4,})\.mp4)/framing(/video)?",
                                     url.path)
        if framing_route:
            try:
                clip, path = self.editor_clip(*framing_route.groups()[:2])
                source, geometry = framing_source(clip, path)
            except (ValueError, OSError):
                return self.json({"error": "Исходный кадр недоступен."}, 404)
            return self.send_file(source, False) if framing_route[3] else self.json({**geometry, "manual_fit": True})
        match = re.fullmatch(
            r"/api/jobs/([a-f0-9]{32})(?:/((?:clip-[1-9]\d*|live-\d{4,})(?:-sub-[a-z]+)?\.mp4))?",
            url.path,
        )
        if not match:
            return self.send_error(404)
        job_id, name = match.groups()
        with LOCK:
            job = JOBS.get(job_id, {}).copy()
        if not job:
            return self.send_error(404)
        if name:
            original = {clip["name"] for clip in job["clips"]}
            subtitled = {file for styles in job.get("caption_results", {}).values() for file in styles.values()}
            if name not in original | subtitled:
                return self.send_error(404)
            return self.send_file(CACHE / job_id / name, url.query == "download=1")
        return self.json(job)

def main(open_browser=False):
    port = int(os.environ.get("CLIP_PORT", str(PORT)))
    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        url = f"http://localhost:{port}{APP_PATH}"
        print(f"ClipFinder: {url}", flush=True)
        if open_browser:
            if sys.platform == "darwin":
                subprocess.Popen(["open", url])
            else:
                webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main("--open" in sys.argv)
