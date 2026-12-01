"""A throwaway OpenSubtitles API server for the worker tests (contract L24).

The worker talks HTTPS to `api.opensubtitles.com`; the tests point it at this
server through `OPENSUBTITLES_BASE_URL`, so login, search, quota, rate limits
and download links are exercised over a real socket instead of a mock.

Handlers can be replaced per test: `fake.search_handler = lambda query: ...`
returns `(status, payload)` or `(status, payload, headers)`.
"""

from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

#: A small but valid Spanish SRT, the payload of every fake download.
SRT_BODY = (
    "1\n00:00:01,000 --> 00:00:03,000\nHola, señor.\n\n"
    "2\n00:00:04,000 --> 00:00:06,000\n¿canción?\n"
).encode("utf-8")
#: What a broken source returns instead of subtitles.
HTML_BODY = b"<!DOCTYPE html><html><body>Not found</body></html>"
#: A Latin-1 SRT (é/ñ are single bytes), served by one caching test.
LATIN1_SRT_BODY = (
    "1\n00:00:01,000 --> 00:00:03,000\nEl señor canta una canción.\n"
).encode("latin-1")


def iso_utc(epoch: float) -> str:
    """An OpenSubtitles-style UTC timestamp (`2026-01-01T00:00:00Z`)."""
    return datetime.fromtimestamp(epoch, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def candidate(
    file_id: int,
    *,
    language: str = "es",
    release: str = "Blade.Runner.1982.1080p.BluRay.x264-GRP",
    download_count: int = 100,
    trusted: bool = True,
    hearing_impaired: bool = False,
    ai_translated: bool = False,
    machine_translated: bool = False,
    hash_match: bool = False,
    subtitle_id: int | None = None,
) -> dict:
    """One entry of a search response, shaped like the real API's `data[]`."""
    return {
        "id": str(subtitle_id or file_id),
        "type": "subtitle",
        "attributes": {
            "subtitle_id": str(subtitle_id or file_id),
            "language": language,
            "download_count": download_count,
            "hearing_impaired": hearing_impaired,
            "from_trusted": trusted,
            "ai_translated": ai_translated,
            "machine_translated": machine_translated,
            "release": release,
            "moviehash_match": hash_match,
            "files": [{"file_id": file_id, "file_name": f"{release}.{language}.srt"}],
            "url": f"/subtitles/{file_id}",
        },
    }


class RecordedRequest:
    """One request the worker made, as the server saw it."""

    def __init__(self, method: str, path: str, headers: dict[str, str], body: bytes):
        self.method = method
        self.path = path
        self.headers = headers
        self.body = body

    @property
    def route(self) -> str:
        """The path without its query string, relative to the base URL."""
        return urlparse(self.path).path

    def header(self, name: str) -> str | None:
        return self.headers.get(name.lower())

    def json(self):
        if not self.body:
            return None
        return json.loads(self.body.decode("utf-8"))

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<RecordedRequest {self.method} {self.path} {self.body!r}>"


class FakeOpenSubtitles:
    """`http.server` on an ephemeral port that speaks the OpenSubtitles v1 API."""

    def __init__(
        self,
        *,
        token: str = "session-token",
        reset_in_seconds: float = 3600.0,
    ) -> None:
        self.token = token
        self.requests: list[RecordedRequest] = []
        self.searches: list[dict[str, str]] = []
        self.downloads: list[int] = []
        self.login_count = 0
        #: file name (e.g. `555.srt`) → bytes, or a callable returning bytes.
        self.files: dict[str, object] = {}
        self.remaining = 20
        self.reset_at = time.time() + reset_in_seconds
        self.login_handler = None
        self.search_handler = None
        self.download_handler = None
        self._lock = threading.Lock()
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), self._make_handler())
        self._server.daemon_threads = True
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    # -- lifecycle ---------------------------------------------------------
    def start(self) -> "FakeOpenSubtitles":
        self._thread.start()
        return self

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)

    def __enter__(self) -> "FakeOpenSubtitles":
        return self.start()

    def __exit__(self, *_exc) -> None:
        self.close()

    # -- addressing --------------------------------------------------------
    @property
    def url(self) -> str:
        host, port = self._server.server_address[:2]
        return f"http://{host}:{port}"

    @property
    def base_url(self) -> str:
        return f"{self.url}/api/v1"

    # -- scripting ---------------------------------------------------------
    def serve_file(self, file_id: int, body: bytes) -> None:
        """Serve `body` for the download of `file_id` (default: `SRT_BODY`)."""
        self.files[f"{file_id}.srt"] = body

    def reset_in(self, seconds: float) -> None:
        """Move the quota reset point to `now + seconds`."""
        self.reset_at = time.time() + seconds

    def routes(self) -> list[str]:
        with self._lock:
            return [request.route for request in self.requests]

    def quota_body(self) -> dict:
        return {
            "message": "quota exceeded",
            "requests": 1,
            "remaining": 0,
            "reset_time_utc": iso_utc(self.reset_at),
        }

    def default_download(self, file_id: int) -> tuple[int, object, dict]:
        self.remaining = max(self.remaining - 1, 0)
        return (
            200,
            {
                "link": f"{self.url}/files/{file_id}.srt",
                "file_name": f"{file_id}.srt",
                "requests": 1,
                "remaining": self.remaining,
                "message": "ok",
                "reset_time_utc": iso_utc(self.reset_at),
            },
            {},
        )

    def default_login(self) -> tuple[int, object, dict]:
        return (
            200,
            {
                "token": self.token,
                "status": 1,
                "base_url": self.base_url,
                "user": {
                    "allowed_downloads": 20,
                    "remaining_downloads": self.remaining,
                    "level": "Sub leecher",
                    "vip": False,
                },
            },
            {},
        )

    # -- internals ---------------------------------------------------------
    def _dispatch(self, request: RecordedRequest) -> tuple[int, object, dict]:
        route = request.route
        if request.method == "POST" and route.endswith("/login"):
            self.login_count += 1
            if self.login_handler is not None:
                return _triple(self.login_handler(request))
            return self.default_login()
        if request.method == "GET" and route.endswith("/subtitles"):
            query = {
                key: values[0]
                for key, values in parse_qs(urlparse(request.path).query).items()
            }
            self.searches.append(query)
            if self.search_handler is not None:
                return _triple(self.search_handler(query))
            return 200, {"total_count": 0, "data": []}, {}
        if request.method == "POST" and route.endswith("/download"):
            payload = request.json() or {}
            file_id = payload.get("file_id")
            self.downloads.append(file_id)
            if self.download_handler is not None:
                return _triple(self.download_handler(file_id, payload))
            return self.default_download(file_id)
        if request.method == "GET" and "/files/" in route:
            name = route.rsplit("/", 1)[-1]
            body = self.files.get(name, SRT_BODY)
            if callable(body):
                body = body()
            return 200, body, {"content-type": "application/octet-stream"}
        return 404, {"message": "not found"}, {}

    def _make_handler(self):
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):  # noqa: N802 - http.server naming
                self._respond()

            def do_POST(self):  # noqa: N802 - http.server naming
                self._respond()

            def _respond(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                request = RecordedRequest(
                    self.command,
                    self.path,
                    {key.lower(): value for key, value in self.headers.items()},
                    body,
                )
                with fake._lock:
                    fake.requests.append(request)
                status, payload, headers = fake._dispatch(request)
                if payload is None:
                    data = b""
                elif isinstance(payload, bytes):
                    data = payload
                else:
                    data = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                if not isinstance(payload, bytes) and data:
                    self.send_header("Content-Type", "application/json")
                for name, value in headers.items():
                    self.send_header(name, str(value))
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                if data:
                    self.wfile.write(data)

            def log_message(self, *_args):  # silence the test output
                pass

        return Handler


def _triple(result) -> tuple[int, object, dict]:
    """Handlers may return `(status, payload)` or `(status, payload, headers)`."""
    if len(result) == 2:
        status, payload = result
        return status, payload, {}
    return result


def unused_port() -> int:
    """A port nothing listens on (used to simulate an unreachable API)."""
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def in_seconds(seconds: float) -> str:
    """An ISO UTC timestamp `seconds` from now (for quota reset assertions)."""
    return iso_utc(time.time() + seconds)


__all__ = [
    "candidate",
    "FakeOpenSubtitles",
    "HTML_BODY",
    "in_seconds",
    "iso_utc",
    "LATIN1_SRT_BODY",
    "RecordedRequest",
    "SRT_BODY",
    "unused_port",
]
