"""A throwaway HTTP server that stands in for the backend's internal API.

The worker talks to the backend over plain HTTP (contract L22), so the tests
drive a real socket with `http.server` in a background thread instead of
mocking `urllib` — that keeps header, body and status handling honest.
"""

from __future__ import annotations

import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class RecordedRequest:
    """One request the worker made, as the server saw it."""

    def __init__(self, method: str, path: str, headers: dict[str, str], body: bytes):
        self.method = method
        self.path = path
        self.headers = headers
        self.body = body

    @property
    def authorization(self) -> str | None:
        return self.headers.get("authorization")

    def json(self):
        if not self.body:
            return None
        return json.loads(self.body.decode("utf-8"))

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<RecordedRequest {self.method} {self.path} {self.body!r}>"


class FakeBackend:
    """`http.server` on an ephemeral port, with a scriptable response queue.

    `responder` takes a `RecordedRequest` and returns `(status, payload)`; it
    may also mutate files (the token-refresh test rewrites the token file) and
    it wins over the queue. When neither is set the server answers `204`.
    """

    def __init__(self, responder=None):
        self.requests: list[RecordedRequest] = []
        self.responses: list[tuple[int, object]] = []
        self.responder = responder
        self._lock = threading.Lock()
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), self._make_handler())
        self._server.daemon_threads = True
        self._thread = threading.Thread(
            target=self._server.serve_forever, daemon=True
        )

    # -- lifecycle ---------------------------------------------------------
    def start(self) -> "FakeBackend":
        self._thread.start()
        return self

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)

    def __enter__(self) -> "FakeBackend":
        return self.start()

    def __exit__(self, *_exc) -> None:
        self.close()

    # -- addressing --------------------------------------------------------
    @property
    def url(self) -> str:
        host, port = self._server.server_address[:2]
        return f"http://{host}:{port}"

    # -- scripting ---------------------------------------------------------
    def queue(self, status: int, payload=None) -> "FakeBackend":
        self.responses.append((status, payload))
        return self

    def paths(self) -> list[str]:
        with self._lock:
            return [request.path for request in self.requests]

    def wait_for_requests(self, count: int, timeout: float = 5.0) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                if len(self.requests) >= count:
                    return True
            time.sleep(0.005)
        with self._lock:
            return len(self.requests) >= count

    # -- internals ---------------------------------------------------------
    def _next_response(self, request: RecordedRequest) -> tuple[int, object]:
        if self.responder is not None:
            return self.responder(request)
        with self._lock:
            if self.responses:
                return self.responses.pop(0)
        return 204, None

    def _make_handler(self):
        backend = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self):  # noqa: N802 - http.server naming
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                request = RecordedRequest(
                    "POST",
                    self.path,
                    {key.lower(): value for key, value in self.headers.items()},
                    body,
                )
                with backend._lock:
                    backend.requests.append(request)
                status, payload = backend._next_response(request)
                if payload is None:
                    data = b""
                elif isinstance(payload, bytes):
                    data = payload
                else:
                    data = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                if data:
                    self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                if data:
                    self.wfile.write(data)

            def log_message(self, *_args):  # silence the test output
                pass

        return Handler


def unused_port() -> int:
    """A port nothing listens on (used to simulate the backend being down)."""
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]
