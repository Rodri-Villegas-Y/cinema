"""HTTP client for the backend's internal worker API (contract L22).

Three routes, JSON over HTTP, `Authorization: Bearer <token>`:

    POST /api/internal/subtitle-jobs/claim              → 200 {job} | 204
    POST /api/internal/subtitle-jobs/:itemId/progress   → 204
    POST /api/internal/subtitle-jobs/:itemId/result     → 204

The worker never opens the backend's SQLite database (it lives on a Docker
Desktop bind mount where cross-container locking is not reliable); this client
is the whole surface it needs.

Errors are typed so the loop can tell "the backend is not up yet" (retry with
backoff) from "this job is broken" (report a failure, keep going).
"""

from __future__ import annotations

import json
import logging
import os
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from .config import Config

#: Prefix the backend mounts the internal route plugin on.
INTERNAL_PREFIX = "/api/internal"
#: A job claim can wait on the database, so this is generous but bounded.
DEFAULT_TIMEOUT_SECONDS = 30.0


class WorkerClientError(Exception):
    """Base class for everything this client raises."""


class TokenUnavailable(WorkerClientError):
    """The token file does not exist yet (the backend creates it on boot)."""


class ConnectionFailure(WorkerClientError):
    """The backend is unreachable: refused, reset or timed out."""


class Unauthorized(WorkerClientError):
    """The backend rejected the token, even after re-reading it once."""

    status = 401


class BackendError(WorkerClientError):
    """The backend answered with something the contract does not allow."""

    def __init__(self, message: str, status: int | None = None, body: str = ""):
        super().__init__(message)
        self.status = status
        self.body = body


class TokenStore:
    """The shared secret: `WORKER_TOKEN` from env, else `DATA_DIR/worker.token`."""

    def __init__(self, configured: str | None, path: str | os.PathLike[str]):
        self._configured = (configured or "").strip()
        self.path = Path(path)
        self._cached: str | None = None

    def get(self) -> str:
        """Current token; raises `TokenUnavailable` while the file is missing."""
        if self._configured:
            return self._configured
        if self._cached:
            return self._cached
        return self.reload()

    def reload(self) -> str:
        """Re-read the file (used once after a `401`)."""
        if self._configured:
            return self._configured
        try:
            token = self.path.read_text(encoding="utf-8").strip()
        except OSError as exc:
            self._cached = None
            raise TokenUnavailable(
                f"worker token file {self.path} is not readable yet: {exc}"
            ) from exc
        if not token:
            self._cached = None
            raise TokenUnavailable(f"worker token file {self.path} is empty")
        self._cached = token
        return token


class WorkerClient:
    """Minimal, typed client for the three internal routes."""

    def __init__(
        self,
        config: Config,
        *,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        opener=None,
        tokens: TokenStore | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self.backend_url = config.backend_url.rstrip("/")
        self.timeout = timeout
        self._opener = opener or urllib.request.urlopen
        self._tokens = tokens or TokenStore(
            config.worker_token, config.worker_token_file
        )
        self._log = logger or logging.getLogger("cinema_worker.client")

    # -- public API --------------------------------------------------------
    def claim(self) -> dict[str, Any] | None:
        """Next job, or `None` when the queue is empty (`204`)."""
        status, body = self._post("/subtitle-jobs/claim")
        if status == 204:
            return None
        payload = self._decode(status, body, "/subtitle-jobs/claim")
        job = payload.get("job")
        if not isinstance(job, dict):
            raise BackendError(
                "claim response has no job object", status=status, body=_excerpt(body)
            )
        return job

    def progress(
        self, item_id: int, state: str, detail: str | None = None
    ) -> None:
        """Report a stage transition (`searching`, `syncing`, …)."""
        payload: dict[str, Any] = {"state": state}
        if detail:
            payload["detail"] = detail
        path = f"/subtitle-jobs/{item_id}/progress"
        status, body = self._post(path, payload)
        self._expect_no_content(status, body, path)

    def result(
        self,
        item_id: int,
        *,
        state: str,
        tracks: Iterable[Mapping[str, Any]] = (),
        error: str | None = None,
        detail: str | None = None,
        retry_after_seconds: int | None = None,
    ) -> None:
        """Report the terminal state of a job and the tracks it produced.

        `retryAfterSeconds` puts the item back in the queue after that delay
        instead of finishing it (L24 rule 7).
        """
        payload: dict[str, Any] = {
            "state": state,
            "tracks": [dict(track) for track in tracks],
        }
        if error:
            payload["error"] = error
        if detail:
            payload["detail"] = detail
        if retry_after_seconds is not None:
            payload["retryAfterSeconds"] = int(retry_after_seconds)
        path = f"/subtitle-jobs/{item_id}/result"
        status, body = self._post(path, payload)
        self._expect_no_content(status, body, path)

    def transcode_active(self) -> bool:
        """Whether Jellyfin is transcoding right now (T14, L43).

        Fail-open: any error (backend down, token rejected, non-200) means
        `False` — there is no playback to protect, so generation proceeds.
        """
        try:
            status, body = self._post("/playback/transcode-active")
        except WorkerClientError as exc:
            self._log.warning(
                "cannot check transcode activity (%s); assuming none", exc
            )
            return False
        if status != 200:
            return False
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return False
        if not isinstance(payload, dict):
            return False
        return payload.get("transcodeActive") is True

    def report_device(self, device: str) -> None:
        """Report the resolved transcription device once at startup (T15, L45).

        Fail-open: a failed report is logged, never fatal — the capability UI
        simply shows the whisper device as `unknown`.
        """
        try:
            status, body = self._post("/worker/device", {"device": device})
            self._expect_no_content(status, body, "/worker/device")
        except WorkerClientError as exc:
            self._log.warning(
                "cannot report the transcription device (%s)", exc
            )

    # -- transport ---------------------------------------------------------
    def _url(self, path: str) -> str:
        return f"{self.backend_url}{INTERNAL_PREFIX}{path}"

    def _post(
        self, path: str, payload: Mapping[str, Any] | None = None
    ) -> tuple[int, bytes]:
        """POST once; on `401` re-read the token file and retry exactly once."""
        token = self._tokens.get()
        status, body = self._send(path, payload, token)
        if status == 401:
            try:
                refreshed = self._tokens.reload()
            except TokenUnavailable as exc:
                raise Unauthorized(str(exc)) from exc
            if refreshed != token:
                self._log.warning(
                    "backend rejected the worker token; retrying with the "
                    "token from %s",
                    self._tokens.path,
                )
                status, body = self._send(path, payload, refreshed)
        if status == 401:
            raise Unauthorized(
                "the backend rejected the worker token (401); check WORKER_TOKEN "
                "or the token file"
            )
        return status, body

    def _send(
        self, path: str, payload: Mapping[str, Any] | None, token: str
    ) -> tuple[int, bytes]:
        url = self._url(path)
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "User-Agent": "cinema-subtitle-worker",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=data, headers=headers, method="POST")

        try:
            with self._opener(request, timeout=self.timeout) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as exc:
            try:
                body = exc.read()
            finally:
                exc.close()
            return exc.code, body
        except urllib.error.URLError as exc:
            raise ConnectionFailure(f"cannot reach {url}: {exc.reason}") from exc
        except OSError as exc:  # timeouts, resets, DNS failures
            raise ConnectionFailure(f"cannot reach {url}: {exc}") from exc

    # -- response handling -------------------------------------------------
    def _decode(self, status: int, body: bytes, path: str) -> dict[str, Any]:
        if status != 200:
            raise BackendError(
                f"POST {path} returned {status}", status=status, body=_excerpt(body)
            )
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise BackendError(
                f"POST {path} returned malformed JSON", status=status, body=_excerpt(body)
            ) from exc
        if not isinstance(payload, dict):
            raise BackendError(
                f"POST {path} returned a non-object body",
                status=status,
                body=_excerpt(body),
            )
        return payload

    def _expect_no_content(self, status: int, body: bytes, path: str) -> None:
        if status == 204 or status == 200:
            return
        raise BackendError(
            f"POST {path} returned {status}", status=status, body=_excerpt(body)
        )


def _excerpt(body: bytes, limit: int = 200) -> str:
    """A short, printable slice of a response body for an error message."""
    text = body.decode("utf-8", errors="replace").strip()
    return text[:limit]


__all__: Sequence[str] = (
    "BackendError",
    "ConnectionFailure",
    "DEFAULT_TIMEOUT_SECONDS",
    "INTERNAL_PREFIX",
    "TokenStore",
    "TokenUnavailable",
    "Unauthorized",
    "WorkerClient",
    "WorkerClientError",
)
