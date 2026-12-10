"""Read HLS over HTTPS and pass the media bytes to the local recorder."""

import json
import logging
import sys
from pathlib import Path

from streamlink import Streamlink
from streamlink.stream.hls import HLSStream
from streamlink.stream.hls.hls import HLSStreamReader, HLSStreamWorker


class TimedWorker(HLSStreamWorker):
    def iter_segments(self):
        elapsed = 0.0
        written = False
        segments = super().iter_segments()
        queued = None
        try:
            while True:
                segment = segments.send(queued)
                if not written and segment.date and segment.date.tzinfo:
                    origin = segment.date.timestamp() - elapsed
                    try:
                        pending = Path("chat-clock.tmp")
                        pending.write_text(str(origin))
                        pending.replace("chat-clock")
                    except OSError:
                        pass
                    written = True
                elapsed += segment.duration
                # Streamlink sends back whether the writer accepted this segment.
                queued = yield segment
        except StopIteration:
            return
        finally:
            segments.close()


class TimedReader(HLSStreamReader):
    __worker__ = TimedWorker


class TimedStream(HLSStream):
    __reader__ = TimedReader


def main():
    options = json.load(sys.stdin)
    logging.disable(logging.CRITICAL)
    session = Streamlink()
    session.set_option("http-timeout", 12)
    session.set_option("stream-timeout", 20)
    stream_type = TimedStream if options.get("chat_clock") else HLSStream
    stream = stream_type(session, options["url"], headers=options["headers"])
    if options["packed_audio"]:
        # Leave ID3 tags to FFmpeg, which handles more versions than Streamlink's timestamp parser.
        stream.parse_packed_audio = False
    try:
        with stream.open() as source:
            while chunk := source.read(64 * 1024):
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()
    except BrokenPipeError:
        pass
    except Exception as error:
        print(f"HLS read failed: {type(error).__name__}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
