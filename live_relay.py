"""Feed FFmpeg from HLS workers on platforms without inherited descriptors."""

import socket
import threading
from contextlib import closing


class LiveRelay:
    def __init__(self, source):
        self.source = source
        self.stop_requested = threading.Event()
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(1)
        self.listener.settimeout(.25)
        self.url = f"tcp://127.0.0.1:{self.listener.getsockname()[1]}"
        self.thread = threading.Thread(target=self.forward, daemon=True)
        self.thread.start()

    def forward(self):
        try:
            with closing(self.listener):
                while not self.stop_requested.is_set():
                    try:
                        connection, _ = self.listener.accept()
                    except TimeoutError:
                        continue
                    break
                else:
                    return
            with connection:
                connection.settimeout(4)
                while not self.stop_requested.is_set():
                    chunk = self.source.read1(64 * 1024)
                    if not chunk:
                        break
                    connection.sendall(chunk)
        except (OSError, ValueError):
            # FFmpeg can close its input early when the stream or recording stops.
            pass
        finally:
            self.source.close()

    def close(self):
        self.stop_requested.set()
        self.listener.close()
        self.thread.join(timeout=5)
