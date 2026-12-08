"""Find reusable videos on Commons and import them for local editing."""

import hashlib
import json
import re
import subprocess
from html.parser import HTMLParser
from urllib.parse import quote, urlencode, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_FOOTAGE_BYTES = 100 * 1024**2
MAX_FOOTAGE_SECONDS = 120
VIDEO_SUFFIXES = {".mp4", ".mov", ".webm", ".ogv", ".mkv", ".m4v"}
USER_AGENT = "ClipFinderLocal/1.0 (desktop stock footage search)"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = build_opener(NoRedirect())


class PlainText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


def plain_text(markup):
    parser = PlainText()
    parser.feed(markup)
    return " ".join(" ".join(parser.parts).split())[:190]


def media_url(value):
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or parsed.netloc != "upload.wikimedia.org"
            or not parsed.path.startswith("/wikipedia/commons/")):
        return ""
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))


def search_commons(query):
    if not 1 <= len(query) <= 100:
        raise ValueError("Введи тему для поиска — от 1 до 100 символов.")
    # CirrusSearch operators are supplied by the app so results remain video files.
    query = " ".join(re.findall(r"[^\W_]+", query, flags=re.UNICODE))
    if not query:
        raise ValueError("Введи слова для поиска футажа.")
    params = dict(action="query", generator="search", gsrsearch=f"{query} filetype:video",
                  gsrnamespace=6, gsrlimit=36, prop="imageinfo",
                  iiprop="url|size|mime|extmetadata", iiurlwidth=320,
                  iiextmetadatafilter="LicenseShortName|LicenseUrl|Artist|Credit",
                  format="json", formatversion=2)
    request = Request("https://commons.wikimedia.org/w/api.php?" + urlencode(params),
                      headers={"User-Agent": USER_AGENT})
    with OPENER.open(request, timeout=15) as response:
        payload = json.load(response)
    if "error" in payload:
        raise OSError("Commons search is unavailable")
    items = []
    for page in sorted(payload.get("query", {}).get("pages", []), key=lambda p: p.get("index", 999)):
        info = (page.get("imageinfo") or [{}])[0]
        if not 0 < info.get("size", 0) <= MAX_FOOTAGE_BYTES:
            continue
        if not (info.get("mime", "").startswith("video/") or info.get("mime") == "application/ogg"):
            continue
        url = media_url(info.get("url", ""))
        if not url:
            continue
        metadata = info.get("extmetadata", {})
        license_name = metadata.get("LicenseShortName", {}).get("value", "")
        license_url = metadata.get("LicenseUrl", {}).get("value", "")
        by = re.fullmatch(r"CC BY (\d\.\d)(?: [A-Z]{2,3})?", license_name)
        if license_name not in ("Public domain", "CC0", "CC0 1.0") and not by:
            continue
        if not license_url:
            license_url = "https://creativecommons.org/publicdomain/zero/1.0/" if license_name.startswith("CC0") else ""
        if by and not license_url:
            license_url = f"https://creativecommons.org/licenses/by/{by[1]}/"
        if license_url:
            license_parts = urlsplit(license_url)
            if (license_parts.scheme not in ("http", "https")
                    or license_parts.netloc not in ("creativecommons.org", "www.creativecommons.org")):
                continue
            license_url = urlunsplit(("https", license_parts.netloc, license_parts.path, "", ""))
        artist = plain_text(metadata.get("Artist", {}).get("value", "")) or plain_text(
            metadata.get("Credit", {}).get("value", "")
        )
        if by and not artist:
            continue
        title = page["title"]
        items.append(dict(id=hashlib.sha256(url.encode()).hexdigest()[:32],
                          title=title.removeprefix("File:"), artist=artist, license=license_name,
                          license_url=license_url, url=url, thumbnail=media_url(info.get("thumburl", "")),
                          source="https://commons.wikimedia.org/wiki/" + quote(title.replace(" ", "_"))))
        if len(items) >= 12:
            break
    return items


def download_stock(item, target):
    request = Request(item["url"], headers={"User-Agent": USER_AGENT})
    with OPENER.open(request, timeout=20) as response, target.open("wb") as stream:
        remaining = MAX_FOOTAGE_BYTES
        while chunk := response.read(256 * 1024):
            remaining -= len(chunk)
            if remaining < 0:
                raise ValueError("Футаж занимает больше 100 МБ.")
            stream.write(chunk)


def copy_studio_footage(source, target, ffmpeg):
    details = ffmpeg("-v", "info", "-protocol_whitelist", "file", "-threads", 1, "-noautorotate",
                     "-i", source, "-map", "0:v:0", "-an", "-vf", "showinfo",
                     "-frames:v", 1, "-f", "null", "-", diagnostics=True).decode(errors="replace")
    track = next((line for line in details.splitlines() if "Stream #0:" in line and "Video:" in line), "")
    if not (re.search(r"Video: h264\b", track)
            and re.search(r"\b(?:30|60) fps\b", track)
            and re.search(r"fmt:yuv420p\b.*sar:[01]/1 s:1080x1920 i:P", details)
            and "displaymatrix:" not in details):
        return False
    ffmpeg("-v", "error", "-protocol_whitelist", "file", "-i", source, "-map", "0:v:0",
           "-an", "-t", MAX_FOOTAGE_SECONDS, "-c:v", "copy", "-movflags", "+faststart", target)
    return True


def normalize_footage(source, target, ffmpeg, *, from_studio=False):
    if from_studio:
        try:
            if copy_studio_footage(source, target, ffmpeg):
                return
        except subprocess.CalledProcessError:
            target.unlink(missing_ok=True)
    ffmpeg("-v", "error", "-protocol_whitelist", "file", "-threads", 2, "-i", source,
           "-map", "0:v:0", "-an", "-t", MAX_FOOTAGE_SECONDS, "-filter_threads", 1,
           "-vf", "scale=w='min(iw,1920)':h='min(ih,1920)':force_original_aspect_ratio=decrease:"
                  "force_divisible_by=2,setsar=1",
           "-c:v", "libx264", "-threads", 2, "-preset", "veryfast", "-crf", 18,
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", target)


def preset_footage(directory):
    items = []
    for slug, title in (
        ("ball", "Прыгающий шарик"),
        ("parkour", "Паркур по блокам"),
        ("road", "Поездка за рулём"),
    ):
        id = hashlib.md5(f"clipfinder-preset:{slug}".encode(), usedforsecurity=False).hexdigest()
        address = f"/api/footage/{id}"
        items.append(dict(id=id, title=title, duration=8, video=address + ".mp4",
                          thumbnail=address + ".jpg", path=directory / f"{slug}.mp4",
                          thumbnail_path=directory / f"{slug}.jpg"))
    return items
