"""Read HLS over HTTPS and pass the media bytes to the local recorder."""

import json
import logging
import sys

from streamlink import Streamlink
from streamlink.stream.hls import HLSStream


def main():
    options = json.load(sys.stdin)
    logging.disable(logging.CRITICAL)
    session = Streamlink()
    session.set_option("http-timeout", 12)
    session.set_option("stream-timeout", 20)
    stream = HLSStream(session, options["url"], headers=options["headers"])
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
