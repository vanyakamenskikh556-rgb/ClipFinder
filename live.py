"""Capture live media into a short rolling buffer and render clips asynchronously."""

import csv
import json
import os
import re
import signal
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from highlights import ANALYSIS_SECONDS, BOUNDARY_CONTEXT
from live_relay import LiveRelay
from runtime import node_command, tool_command

BUFFER_SECONDS = ANALYSIS_SECONDS + BOUNDARY_CONTEXT + 16
MAX_YOUTUBE_SESSION_BYTES = 64 * 1024


def youtube_session_file(data):
    """Keep only well-formed YouTube entries from an explicit Netscape export."""
    try:
        lines = data.decode("utf-8-sig").splitlines()
    except UnicodeDecodeError:
        lines = []
    if not lines or lines[0].strip() not in ("# Netscape HTTP Cookie File", "# HTTP Cookie File"):
        raise ValueError("Выбери текстовый файл cookies.txt в формате Netscape.")
    entries = []
    for line in lines[1:]:
        fields = line.removeprefix("#HttpOnly_").split("\t")
        if len(fields) != 7:
            continue
        domain, _, path, secure, expires, name, value = fields
        host = domain.lower().lstrip(".")
        if (host == "youtube.com" or host.endswith(".youtube.com")) and re.fullmatch(
            r"\.?[a-zA-Z0-9.-]+", domain
        ) and path.startswith("/") and secure in ("TRUE", "FALSE") and (
            not expires or expires.isascii() and expires.isdecimal()
        ) and name and value and not any(ord(char) < 32 for field in fields for char in field):
            entries.append(line)
    if not entries:
        raise ValueError("В выбранном файле нет cookies YouTube.")
    return ("# Netscape HTTP Cookie File\n" + "\n".join(entries) + "\n").encode()

def live_url(value):
    url = urlsplit(value.strip())
    if url.scheme != "https" or url.netloc.lower() != url.hostname:
        raise ValueError("Вставь HTTPS-ссылку на прямой эфир Twitch или YouTube.")
    path = url.path.rstrip("/")
    if url.hostname in ("twitch.tv", "www.twitch.tv", "m.twitch.tv"):
        if re.fullmatch(r"/[A-Za-z0-9_]{2,25}", path):
            return "https://www.twitch.tv" + path
    if url.hostname in ("youtube.com", "www.youtube.com", "m.youtube.com"):
        if path == "/watch":
            video = parse_qs(url.query).get("v", [""])[0]
            if re.fullmatch(r"[A-Za-z0-9_-]{11}", video):
                return "https://www.youtube.com/watch?v=" + video
        if re.fullmatch(r"/live/[A-Za-z0-9_-]{11}|/@[\w.-]+/live|/channel/[A-Za-z0-9_-]+/live", path):
            return "https://www.youtube.com" + path
    if url.hostname == "youtu.be" and re.fullmatch(r"/[A-Za-z0-9_-]{11}", path):
        return "https://www.youtube.com/watch?v=" + path[1:]
    raise ValueError("Для Twitch вставь ссылку на канал, для YouTube — ссылку на сам эфир.")

def resolve_live(url, youtube_session=None):
    cmd = [
        *tool_command("yt_dlp"), "--ignore-config", "--no-playlist",
        "--skip-download", "--socket-timeout", "10", "--extractor-retries", "0",
        "--match-filter", "is_live",
        "-f", "b[protocol^=m3u8][height<=720]/bv[protocol^=m3u8][height<=720]+ba[protocol^=m3u8]/b[protocol^=m3u8]",
        "--dump-single-json",
    ]
    node = node_command()
    if node:
        cmd.extend(["--js-runtimes", "node:" + node])
    if youtube_session:
        if urlsplit(url).hostname != "www.youtube.com":
            raise ValueError("Файл сессии можно использовать только для эфира YouTube.")
        with tempfile.TemporaryDirectory(prefix="clipfinder-youtube-") as directory:
            cookie_file = Path(directory) / "cookies.txt"
            with cookie_file.open("xb") as file:
                cookie_file.chmod(0o600)
                file.write(youtube_session)
            result = subprocess.run(
                cmd + ["--cookies", str(cookie_file), "--", url],
                capture_output=True, encoding="utf-8", errors="replace", timeout=30,
            )
    else:
        result = subprocess.run(cmd + ["--", url], capture_output=True, encoding="utf-8", errors="replace", timeout=30)
    if result.returncode or not result.stdout.strip():
        if "sign in to confirm your age" in result.stderr.casefold():
            if youtube_session:
                raise ValueError("YouTube не подтвердил возраст для этой сессии. Проверь доступ к эфиру в аккаунте и выбери свежий cookies.txt.")
            raise ValueError(
                "YouTube требует входа и подтверждения возраста для этого эфира. "
                "Чтобы использовать аккаунт, открой «Сессия YouTube» и выбери cookies.txt."
            )
        if youtube_session:
            raise ValueError("Не удалось получить прямой эфир с этой сессией. Проверь, что эфир идёт и доступен в твоём аккаунте.")
        raise ValueError("Не удалось открыть прямой эфир. Проверь, что трансляция сейчас идёт и доступна без входа.")
    metadata = json.loads(result.stdout)
    formats = metadata.get("requested_formats") or [metadata]
    streams = [(item.get("url", ""), item.get("http_headers") or metadata.get("http_headers") or {})
               for item in formats]
    if not metadata.get("is_live") or not all(url.startswith("https://") for url, _ in streams):
        raise ValueError("По этой ссылке сейчас нет доступного прямого эфира.")
    return streams, metadata.get("title") or ""

def stop_process(process):
    if process and process.poll() is None:
        if os.name == "nt":
            process.terminate()
        else:
            process.send_signal(signal.SIGINT)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

class LiveSession:
    def __init__(self, folder, ffmpeg, demo_audio, options, publish, make_clip, youtube_session=None):
        self.folder = folder
        self.ffmpeg = ffmpeg
        self.demo_audio = demo_audio
        self.options = options
        self.publish = publish
        self.make_clip = make_clip
        self.youtube_session = youtube_session
        self.stop_requested = threading.Event()
        self.finished = threading.Event()
        self.lock = threading.Lock()
        self.worker = None
        self.relays = []
        self.pending = None
        self.rendering = False
        self.buffer_seconds = 0
        self.min_buffer = max(15, options.get("custom_seconds", 15))
        self.clips = []
        self.next_block = ANALYSIS_SECONDS
        self.number = 0

    def queue_clip(self, action):
        with self.lock:
            if self.stop_requested.is_set() or self.finished.is_set():
                raise ValueError("Сначала подключись к эфиру.")
            if self.pending or self.rendering:
                raise ValueError("Дождись завершения текущего клипа.")
            if self.buffer_seconds < self.min_buffer:
                raise ValueError("Буфер ещё заполняется. Подожди несколько секунд.")
            self.pending = action
            self.publish(busy=True, analysis_stage=1, analysis_block=None,
                         clip_status="Подготавливаем видео для анализа…")

    def capture_command(self, input_args):
        return [str(self.ffmpeg), "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                *input_args, "-f", "segment", "-segment_time", "8",
                "-segment_list", "segments.csv", "-segment_list_type", "csv", "-segment_list_size", "0",
                "-reset_timestamps", "1", "part-%08d.ts"]

    def input_args(self, producers, log):
        if self.options["demo"]:
            self.publish(title="Демонстрационная трансляция")
            return ["-re", "-f", "lavfi", "-i", "testsrc2=s=480x270:r=20",
                    "-stream_loop", "-1", "-i", str(self.demo_audio),
                    "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264",
                    "-threads", "2", "-preset", "ultrafast", "-g", "40", "-c:a", "aac"]
        session, self.youtube_session = self.youtube_session, None
        streams, title = resolve_live(self.options["url"], session)
        self.publish(title=title)
        if self.stop_requested.is_set():
            return []
        inputs = []
        for index, (url, headers) in enumerate(streams):
            public_headers = {key: value for key, value in headers.items()
                              if key.lower() in ("user-agent", "origin", "referer")}
            producer = subprocess.Popen(tool_command("live_ingest"), cwd=self.folder,
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log)
            producers.append(producer)
            with producer.stdin:
                options = dict(url=url, headers=public_headers, packed_audio=index == 1)
                producer.stdin.write(json.dumps(options).encode())
            if os.name == "nt":
                relay = LiveRelay(producer.stdout)
                self.relays.append(relay)
                source = relay.url
            else:
                source = f"pipe:{producer.stdout.fileno()}"
            inputs.extend(["-thread_queue_size", "256", "-i", source])
        audio = "1:a:0" if len(streams) > 1 else "0:a:0?"
        return [*inputs, "-map", "0:v:0", "-map", audio, "-c", "copy"]

    def segments(self):
        listing = self.folder / "segments.csv"
        if not listing.is_file():
            return []
        rows = []
        for row in csv.reader(listing.read_text().splitlines()):
            if len(row) != 3 or not re.fullmatch(r"part-\d{8}\.ts", row[0]):
                continue
            try:
                begin, end = map(float, row[1:])
            except ValueError:
                continue
            rows.append((row[0], begin, end))
        if not rows:
            return []
        cutoff = rows[-1][2] - BUFFER_SECONDS
        if self.options["auto"]:
            cutoff = min(cutoff, self.next_block - ANALYSIS_SECONDS - BOUNDARY_CONTEXT)
        kept = [row for row in rows if row[2] > cutoff and (self.folder / row[0]).is_file()]
        if kept:
            for path in self.folder.glob("part-*.ts"):
                if path.name < kept[0][0]:
                    path.unlink(missing_ok=True)
        return kept

    def snapshot(self, segments, window, index):
        cutoff = segments[-1][2] - window - 1
        chosen = [part for part in segments if part[2] > cutoff]
        listing = self.folder / "snapshot.txt"
        listing.write_text("".join(f"file '{name}'\n" for name, _, _ in chosen))
        target = self.folder / f"snapshot-{index}.ts"
        subprocess.run(
            [str(self.ffmpeg), "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
             "-f", "concat", "-safe", "1", "-i", listing.name, "-map", "0:v:0",
             "-map", "0:a:0?", "-c", "copy", target.name],
            cwd=self.folder, capture_output=True, timeout=20, check=True,
        )
        return target, chosen[0][1]

    def render_snapshot(self, snapshot, offset, number, block=None):
        filename = f"live-{number:04d}.mp4"
        target = self.folder / filename
        try:
            with self.lock:
                excluded = [(clip["start"] - offset, clip["source_end"] - offset) for clip in self.clips]
            label = f"Блок {block} · " if block else ""

            last_status = ""

            def progress(text):
                nonlocal last_status
                last_status = text
                self.publish(clip_status=label + text)

            def stage(number):
                self.publish(analysis_stage=number)

            result = self.make_clip(snapshot, target, dict(self.options, progress=progress,
                                                           progress_stage=stage), excluded)
            if result is None:
                if not last_status:
                    progress("Нет новых клипов, прошедших оценку и фильтры.")
                return
            start, length, reason, quote, end, camera_fallback, *geometry = result
            with self.lock:
                clip = dict(start=round(offset + start, 2), length=length, reason=reason,
                            quote=quote,
                            name=filename, source_end=round(offset + end, 2),
                            camera_fallback=camera_fallback, layout=self.options["layout"],
                            fit_box=geometry[0] if geometry else None,
                            **(geometry[1] if len(geometry) > 1 else {}))
                self.clips.append(clip)
                self.publish(clips=list(self.clips), clip_status=label + "Клип готов.")
        except ValueError as error:
            self.publish(clip_status=str(error))
        except Exception as error:
            print(f"Live clip failed: {error}", file=sys.stderr, flush=True)
            self.publish(clip_status="Не удалось собрать клип из этого участка. Можно повторить.")
        finally:
            snapshot.unlink(missing_ok=True)
            with self.lock:
                self.rendering = False
                self.publish(busy=False, analysis_stage=0)

    def start_snapshot(self, segments, window, block=None, *, inline=False):
        self.number += 1
        self.publish(busy=True, analysis_stage=1, analysis_block=block,
                     clip_status="Подготавливаем видео для анализа…")
        try:
            path, offset = self.snapshot(segments, window, self.number)
        except (subprocess.SubprocessError, OSError):
            with self.lock:
                self.rendering = False
                self.publish(busy=False, analysis_stage=0, clip_status="Участок недоступен. Попробуй ещё раз.")
            return False
        args = path, offset, self.number, block
        if inline:
            self.render_snapshot(*args)
        else:
            self.worker = threading.Thread(target=self.render_snapshot, args=args, daemon=True)
            self.worker.start()
        return True

    def poll(self, recorder):
        last_progress = time.monotonic()
        last_end = 0.0
        while not self.stop_requested.is_set():
            if recorder.poll() is not None:
                if last_end <= 0 or recorder.returncode:
                    raise ValueError("Поток остановился. Проверь соединение и подключись снова.")
                return "Эфир завершён. Готовые клипы можно скачать."
            segments = self.segments()
            if segments:
                end = segments[-1][2]
                if end > last_end:
                    last_progress, last_end = time.monotonic(), end
                request = None
                with self.lock:
                    self.buffer_seconds = int(min(BUFFER_SECONDS, end - segments[0][1]))
                    if not self.rendering:
                        request, self.pending = self.pending, None
                        if request is None and self.options["auto"] and end >= self.next_block:
                            request = "auto"
                        self.rendering = request is not None
                    block_seconds = int(min(ANALYSIS_SECONDS, max(0, end - self.next_block + ANALYSIS_SECONDS)))
                    self.publish(buffer=self.buffer_seconds, status="Эфир идёт.",
                                 capture_block=self.next_block // ANALYSIS_SECONDS,
                                 capture_seconds=block_seconds)
                if request == "auto":
                    boundary = self.next_block
                    block = [row for row in segments if row[1] < boundary]
                    if self.start_snapshot(block, ANALYSIS_SECONDS + BOUNDARY_CONTEXT,
                                           boundary // ANALYSIS_SECONDS):
                        self.next_block += ANALYSIS_SECONDS
                elif request is not None:
                    self.start_snapshot(segments, ANALYSIS_SECONDS)
            if time.monotonic() - last_progress > 50:
                raise ValueError("Эфир перестал отдавать новые кадры. Проверь трансляцию и подключись снова.")
            self.stop_requested.wait(0.7)
        return "Захват остановлен. Готовые клипы можно скачать."

    def finish_blocks(self):
        if not self.options["auto"]:
            return
        segments = self.segments()
        if not segments:
            return
        end = segments[-1][2]
        while end - (self.next_block - ANALYSIS_SECONDS) >= self.min_buffer:
            boundary = min(end, self.next_block)
            block = [row for row in segments if row[1] < boundary]
            window = boundary - (self.next_block - ANALYSIS_SECONDS) + BOUNDARY_CONTEXT
            if not self.start_snapshot(block, window, self.next_block // ANALYSIS_SECONDS, inline=True):
                break
            self.next_block += ANALYSIS_SECONDS

    def run(self):
        recorder = None
        producers = []
        error = False
        status = "Захват остановлен."
        try:
            with (self.folder / "capture.log").open("wb") as log:
                try:
                    inputs = self.input_args(producers, log)
                    if not self.stop_requested.is_set():
                        pipes = tuple(producer.stdout.fileno() for producer in producers)
                        inherited = {"pass_fds": pipes} if os.name != "nt" else {}
                        recorder = subprocess.Popen(self.capture_command(inputs), cwd=self.folder,
                                                    stdout=subprocess.DEVNULL, stderr=log, **inherited)
                finally:
                    if os.name != "nt":
                        for producer in producers:
                            producer.stdout.close()
            if recorder:
                self.publish(state="running", status="Подключились. Заполняем буфер…")
                status = self.poll(recorder)
        except (ValueError, OSError, subprocess.SubprocessError) as failure:
            error = True
            status = str(failure) if isinstance(failure, ValueError) else "Не удалось подключиться к эфиру."
        finally:
            for producer in producers:
                stop_process(producer)
            if recorder and self.relays and recorder.poll() is None:
                # The media workers close the relays, giving FFmpeg time to flush the last segment.
                try:
                    recorder.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    pass
            stop_process(recorder)
            for relay in self.relays:
                relay.close()
            for producer in producers:
                if not producer.stdout.closed:
                    producer.stdout.close()
            self.stop_requested.set()
            if self.worker and self.worker.is_alive():
                self.publish(state="stopping", status="Захват завершён. Сохраняем текущий клип…")
                self.worker.join()
            if recorder and not error:
                self.publish(state="stopping", status="Проверяем оставшуюся часть эфира…")
                try:
                    self.finish_blocks()
                except (OSError, ValueError) as failure:
                    self.publish(clip_status=f"Последний блок недоступен: {failure}")
            for pattern in ("part-*.ts", "snapshot-*", "snapshot.txt", "segments.csv"):
                for file in self.folder.glob(pattern):
                    file.unlink(missing_ok=True)
            self.finished.set()
            self.publish(state="error" if error else "done", status=status, busy=False)
