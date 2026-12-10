"""Read-only Twitch chat inputs and lightweight scoring, with no raw messages in jobs."""

import json
import math
import re
import statistics
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import datetime
from threading import Lock
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

SCOPE = "user:read:chat"
MAX_REPLAY = 32 * 1024 * 1024
EVENTSUB = "wss://eventsub.wss.twitch.tv/ws"
REACTION = re.compile(
    r"(?<!\w)(?:ахах\w*|хах\w*|ору|кек\w*|лол|жесть|клип\w*|что за|kekw|omegalul|lul|pog\w*|wtf|omg|clip it|lmao|no way)(?!\w)|[😂🤣💀😱🔥]",
    re.I,
)


@dataclass(frozen=True)
class ChatPeak:
    time: float
    viewers: int
    reactions: int


def replay_messages(payload):
    try:
        comments = json.loads(payload)["comments"]
    except (ValueError, KeyError, TypeError, RecursionError):
        raise ValueError("Нужен JSON повтора чата, экспортированный через TwitchDownloader.") from None
    if not isinstance(comments, list):
        raise ValueError("В JSON нет списка сообщений Twitch.")
    messages = []
    for comment in comments:
        if not isinstance(comment, dict):
            continue
        sender = comment.get("commenter")
        message = comment.get("message")
        offset = comment.get("content_offset_seconds")
        if (type(offset) not in (int, float) or not 0 <= offset <= 21600
                or not isinstance(sender, dict) or not isinstance(message, dict)):
            continue
        user = sender.get("_id") or sender.get("name") or sender.get("display_name")
        body = message.get("body")
        if isinstance(user, str) and user and isinstance(body, str) and body:
            messages.append((float(offset), user[:80], bool(REACTION.search(body))))
    return messages


def chat_peaks(messages, lag=10.0):
    """Count each viewer once per eight seconds. Shift both tilings to catch boundary bursts."""
    buckets = defaultdict(dict)
    for timestamp, user, reacted in messages:
        for shift in (0, 4):
            start = math.floor((timestamp - shift) / 8) * 8 + shift
            viewer = buckets[shift, start]
            previous = viewer.get(user)
            if previous is None or (reacted and not previous[1]):
                viewer[user] = (timestamp, reacted)
    found = []
    for shift in (0, 4):
        history = {}
        for (offset, start), viewers in sorted(buckets.items()):
            if offset != shift:
                continue
            reaction_times = [timestamp for timestamp, reacted in viewers.values() if reacted]
            reactions = len(reaction_times)
            weight = len(viewers) + 2 * reactions
            previous = [history.get(start - 8 * n, 0) for n in range(1, 16)]
            baseline = statistics.median(previous)
            if (len(viewers) >= 3 and (reactions >= 2 or len(viewers) >= 6)
                    and weight >= max(6, baseline * 1.65 + 2)):
                times = reaction_times if reactions >= 2 else [stamp for stamp, _ in viewers.values()]
                found.append(ChatPeak(statistics.median(times) - lag, len(viewers), reactions))
            history[start] = weight
    selected = []
    for peak in sorted(found, key=lambda p: (p.viewers + 2 * p.reactions, -p.time), reverse=True):
        if all(abs(peak.time - old.time) >= 12 for old in selected):
            selected.append(peak)
    return sorted(selected, key=lambda p: p.time)


def peak_for(peaks, start, end):
    return max((peak for peak in peaks if start <= peak.time < end),
               key=lambda peak: peak.viewers + peak.reactions, default=None)


def shortlist(peaks, regions):
    """Keep up to two 54-second windows per block, merged when they overlap."""
    windows = []
    for left, right in regions:
        local = [peak for peak in peaks if left <= peak.time < right]
        if not local:
            windows.append((left, right))
            continue
        picks = []
        for peak in sorted(local, key=lambda p: p.viewers + 2 * p.reactions, reverse=True):
            if all(abs(peak.time - old) >= 25 for old in picks):
                picks.append(peak.time)
            if len(picks) == 2:
                break
        for anchor in sorted(picks):
            begin, end = max(left, anchor - 36), min(right, anchor + 18)
            if windows and begin <= windows[-1][1]:
                windows[-1] = windows[-1][0], max(windows[-1][1], end)
            else:
                windows.append((begin, end))
    return windows


def twitch_json(url, *, token=None, client=None, body=None, form=None):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if client:
        headers["Client-Id"] = client
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    if form is not None:
        data = urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    try:
        with urlopen(Request(url, data=data, headers=headers), timeout=10) as response:
            return response.status, json.load(response)
    except HTTPError as error:
        with error:
            try:
                return error.code, json.loads(error.read(4096))
            except ValueError:
                return error.code, {}


def begin_device(client_id):
    if not isinstance(client_id, str) or not re.fullmatch(r"[a-zA-Z0-9]{20,80}", client_id):
        raise ValueError("Укажи Client ID своего приложения Twitch.")
    status, data = twitch_json("https://id.twitch.tv/oauth2/device",
                               form={"client_id": client_id, "scopes": SCOPE})
    if status != 200 or not data.get("device_code") or not data.get("user_code"):
        raise ValueError("Twitch не выдал код. Проверь Client ID публичного приложения.")
    return data


def complete_device(client_id, device_code):
    status, data = twitch_json("https://id.twitch.tv/oauth2/token", form={
        "client_id": client_id, "scopes": SCOPE, "device_code": device_code,
        "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
    })
    if status == 200 and data.get("access_token"):
        return data["access_token"]
    if data.get("message") in ("authorization_pending", "slow_down"):
        return None
    raise ValueError("Код истёк или вход отменён. Запроси новый код.")


def channel_identity(channel, token):
    status, account = twitch_json("https://id.twitch.tv/oauth2/validate", token=token)
    if status != 200 or SCOPE not in account.get("scopes", ()) or not account.get("user_id"):
        raise ValueError("Twitch не подтвердил разрешение на чтение чата.")
    client = account["client_id"]
    status, channel_data = twitch_json("https://api.twitch.tv/helix/users?" + urlencode({"login": channel}),
                                       token=token, client=client)
    if status != 200 or not channel_data.get("data"):
        raise ValueError("Чат этого канала Twitch недоступен.")
    return client, account["user_id"], channel_data["data"][0]["id"]


class LiveChat:
    def __init__(self, channel, token, stop, publish):
        self.channel = channel
        self.token = token
        self.stop = stop
        self.publish = publish
        self.lock = Lock()
        self.messages = deque(maxlen=150_000)
        self.seen = {}
        self.count = 0

    def snapshot(self):
        with self.lock:
            return list(self.messages)

    def notification(self, frame, broadcaster):
        meta = frame.get("metadata", {})
        event = frame.get("payload", {}).get("event", {})
        if meta.get("subscription_type") != "channel.chat.message" or event.get("broadcaster_user_id") != broadcaster:
            return
        identifier = event.get("message_id")
        user = event.get("chatter_user_id")
        text = event.get("message", {}).get("text", "")
        if not identifier or not user or not text:
            return
        try:
            timestamp = datetime.fromisoformat(meta["message_timestamp"].replace("Z", "+00:00")).timestamp()
        except (ValueError, TypeError, KeyError):
            timestamp = time.time()
        with self.lock:
            if identifier in self.seen:
                return
            self.seen[identifier] = None
            if len(self.seen) > 2048:
                del self.seen[next(iter(self.seen))]
            self.messages.append((timestamp, user, bool(REACTION.search(text))))
            self.count += 1
            count = self.count
        if count == 1 or count % 10 == 0:
            self.publish(chat_count=count)

    def run(self):
        import websocket

        self.publish(chat_status="Подключаем чат Twitch…")
        try:
            identity = channel_identity(self.channel, self.token)
        except (ValueError, URLError, OSError, KeyError) as error:
            if not self.stop.is_set():
                status = str(error) if isinstance(error, ValueError) else "Не удалось подключить чат Twitch."
                self.publish(chat_status=status + " Видео анализируется как обычно.")
            return
        client, user, broadcaster = identity
        while not self.stop.is_set():
            connection = None
            try:
                connection = websocket.create_connection(EVENTSUB, timeout=8)
                welcome = json.loads(connection.recv())
                if welcome.get("metadata", {}).get("message_type") != "session_welcome":
                    raise ConnectionError
                session = welcome["payload"]["session"]
                if self.stop.is_set():
                    return
                status, _ = twitch_json("https://api.twitch.tv/helix/eventsub/subscriptions",
                                        token=self.token, client=client, body={
                    "type": "channel.chat.message", "version": "1",
                    "condition": {"broadcaster_user_id": broadcaster, "user_id": user},
                    "transport": {"method": "websocket", "session_id": session["id"]},
                })
                if status != 202:
                    self.publish(chat_status="Twitch отклонил подписку на чат. Видео анализируется как обычно.")
                    return
                self.publish(chat_status="Чат Twitch подключён.")
                connection.settimeout(1)
                idle_limit = (session.get("keepalive_timeout_seconds") or 10) + 5
                deadline = time.monotonic() + idle_limit
                validate_at = time.monotonic() + 3600
                while not self.stop.is_set():
                    if time.monotonic() >= validate_at:
                        status, account = twitch_json("https://id.twitch.tv/oauth2/validate", token=self.token)
                        if status == 401 or (status == 200 and SCOPE not in account.get("scopes", ())):
                            self.publish(chat_status="Срок доступа к чату истёк. Видео анализируется как обычно.")
                            return
                        validate_at = time.monotonic() + (3600 if status == 200 else 60)
                    try:
                        frame = json.loads(connection.recv())
                    except websocket.WebSocketTimeoutException:
                        if time.monotonic() > deadline:
                            raise ConnectionError
                        continue
                    deadline = time.monotonic() + idle_limit
                    kind = frame.get("metadata", {}).get("message_type")
                    if kind == "notification":
                        self.notification(frame, broadcaster)
                    elif kind == "session_reconnect":
                        reconnect = frame["payload"]["session"]["reconnect_url"]
                        url = urlsplit(reconnect)
                        if url.scheme != "wss" or url.netloc != "eventsub.wss.twitch.tv":
                            raise ConnectionError
                        # Twitch keeps notifications flowing on the old socket until welcome on the new one.
                        next_connection = websocket.create_connection(reconnect, timeout=8)
                        try:
                            resumed = json.loads(next_connection.recv())
                            if resumed.get("metadata", {}).get("message_type") != "session_welcome":
                                raise ConnectionError
                            connection.close(timeout=1)
                        except Exception:
                            next_connection.close(timeout=1)
                            raise
                        connection = next_connection
                        connection.settimeout(1)
                        resumed_session = resumed["payload"]["session"]
                        idle_limit = (resumed_session.get("keepalive_timeout_seconds") or 10) + 5
                        deadline = time.monotonic() + idle_limit
                    elif kind == "revocation":
                        self.publish(chat_status="Доступ к чату отозван. Видео анализируется как обычно.")
                        return
            except (OSError, ValueError, KeyError, websocket.WebSocketException):
                if not self.stop.is_set():
                    self.publish(chat_status="Чат Twitch временно недоступен. Переподключаем…")
                    self.stop.wait(5)
            finally:
                if connection is not None:
                    connection.close(timeout=1)
