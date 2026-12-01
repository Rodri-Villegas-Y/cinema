"""OpenSubtitles API client (contract L24).

Three calls, JSON over HTTPS:

    POST /login                 → {token, base_url, user:{remaining_downloads}}
    GET  /subtitles?<query>     → {data:[…]}            (does not use quota)
    POST /download {file_id}    → {link, remaining, reset_time_utc}
    GET  <link>                 → the subtitle file itself

Rules that live here, so the stage never has to think about them:

- the token from `/login` (plus the `base_url` it returns) is cached in
  `STATE_DIR/opensubtitles.json` with an expiry; a `401` anywhere else triggers
  exactly one re-login and one retry;
- a `401` **on login** means the configured credentials are wrong: those
  credentials are blocked for an hour and the failure is logged without the
  api key, the password or the token;
- requests are paced to at most 4 per second (one every 250 ms);
- `429` honours `Retry-After` and retries once;
- `406` means "no downloads left today" and becomes `QuotaExceeded(reset_at)`;
- network failures and `5xx` become `Transient`, never a crash.
"""

from __future__ import annotations

import json
import logging
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, Mapping

from .config import Config
from .state import OpensubtitlesState, StateStore

#: Public API base; `OPENSUBTITLES_BASE_URL` overrides it (tests point it here).
DEFAULT_BASE_URL = "https://api.opensubtitles.com/api/v1"


def normalise_base_url(value: str, fallback: str) -> str:
    """Turn the `base_url` of a /login answer into a usable API base URL.

    The real API answers with a bare host (`api.opensubtitles.com`, seen
    live), not a URL; a full URL (what test servers use) is kept as it is.
    """
    text = value.strip()
    if not text:
        return fallback
    if "://" not in text:
        text = "https://" + text
    parts = urllib.parse.urlsplit(text)
    if not parts.netloc:
        return fallback
    path = parts.path.rstrip("/") or "/api/v1"
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, path, "", ""))


#: The API requires a descriptive User-Agent (L24, verified live).
USER_AGENT = "Cinema v0.1.0"
#: A token is valid for a day; refresh a minute early.
TOKEN_TTL_SECONDS = 24 * 60 * 60
TOKEN_REFRESH_MARGIN_SECONDS = 60
#: Wrong credentials are not retried for an hour (L24 rule 1).
LOGIN_BLOCK_SECONDS = 60 * 60
#: The documented limit is 5 req/s; stay at 4 to leave room for retries.
MIN_REQUEST_INTERVAL_SECONDS = 0.25
#: `Retry-After` fallback when the header is missing or unparsable.
DEFAULT_RETRY_AFTER_SECONDS = 1.0
#: HTTP statuses that carry a body with the quota/reset information.
HTTP_QUOTA_EXCEEDED = 406
HTTP_TOO_MANY_REQUESTS = 429
HTTP_UNAUTHORIZED = 401


class OpensubtitlesError(Exception):
    """Base class for every failure of this source."""


class AuthenticationFailed(OpensubtitlesError):
    """The credentials or the session token were rejected."""


class QuotaExceeded(OpensubtitlesError):
    """No downloads left today (`406`), with the reset moment if known."""

    def __init__(self, message: str, *, reset_at: float | None = None):
        super().__init__(message)
        self.reset_at = reset_at


class Transient(OpensubtitlesError):
    """A network failure or a `5xx`: worth another attempt later."""


class ApiError(OpensubtitlesError):
    """Any other unexpected answer from the API."""


@dataclass(frozen=True)
class DownloadLink:
    """What `POST /download` hands back before the file itself is fetched."""

    link: str
    file_name: str | None = None
    remaining: int | None = None
    reset_at: float | None = None


def parse_reset_time(payload: Mapping[str, Any]) -> float | None:
    """Epoch seconds from `reset_time_utc` (or `reset_time`) when present."""
    raw = payload.get("reset_time_utc") or payload.get("reset_time")
    if isinstance(raw, str) and raw.strip():
        text = raw.strip().replace("Z", "+00:00")
        try:
            moment = datetime.fromisoformat(text)
        except ValueError:
            moment = None
        if moment is not None:
            if moment.tzinfo is None:
                moment = moment.replace(tzinfo=timezone.utc)
            return moment.timestamp()
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return float(raw)
    return None


def _integer(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().lstrip("-").isdigit():
        return int(value.strip())
    return None


def _decode_json(raw: bytes) -> dict[str, Any]:
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return payload if isinstance(payload, dict) else {}


class OpensubtitlesClient:
    """The API surface the `opensubtitles` stage is allowed to use."""

    def __init__(
        self,
        config: Config,
        *,
        state: StateStore | None = None,
        opener: Callable[..., Any] | None = None,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], None] = time.sleep,
        min_interval: float = MIN_REQUEST_INTERVAL_SECONDS,
        timeout: float = 30.0,
        logger: logging.Logger | None = None,
    ) -> None:
        self._api_key = config.opensubtitles_api_key or ""
        self._username = config.opensubtitles_username or ""
        self._password = config.opensubtitles_password or ""
        self._base = (config.opensubtitles_base_url or DEFAULT_BASE_URL).rstrip("/")
        self._store = state or StateStore(config.state_dir)
        self._opener = opener or urllib.request.urlopen
        self._clock = clock
        self._sleep = sleep
        self._min_interval = max(float(min_interval), 0.0)
        self._timeout = timeout
        self._log = logger or logging.getLogger("cinema_worker.opensubtitles")
        self._token: str | None = None
        self._token_expires_at: float | None = None
        self._last_request: float | None = None

    # -- readings the stage uses ------------------------------------------
    @property
    def state(self) -> StateStore:
        return self._store

    def now(self) -> float:
        return self._clock()

    def quota(self) -> tuple[int | None, float | None]:
        """`(remaining, reset_at)` as last reported by the API."""
        state = self._store.load()
        return state.remaining, state.reset_at

    # -- calls -------------------------------------------------------------
    def login(self, *, force: bool = False) -> str:
        """A usable session token, logging in (and caching) when needed."""
        now = self._clock()
        state = self._store.load()

        blocked_until = state.login_blocked_until
        if blocked_until is not None and now < blocked_until:
            raise AuthenticationFailed(
                "opensubtitles rejected the configured credentials; not "
                "retrying until the block expires"
            )

        if not force:
            if self._token and self._token_expires_at and now < self._token_expires_at:
                return self._token
            if (
                state.token
                and state.token_expires_at
                and now < state.token_expires_at - TOKEN_REFRESH_MARGIN_SECONDS
            ):
                self._token = state.token
                self._token_expires_at = state.token_expires_at
                if state.base_url:
                    self._base = normalise_base_url(state.base_url, self._base)
                return state.token

        status, raw, _headers = self._send(
            "POST",
            f"{self._base}/login",
            body={"username": self._username, "password": self._password},
        )
        if status == HTTP_UNAUTHORIZED:
            state.login_blocked_until = now + LOGIN_BLOCK_SECONDS
            self._store.save(state)
            self._log.warning(
                "opensubtitles rejected the configured credentials; those "
                "credentials will not be retried for %d minutes",
                LOGIN_BLOCK_SECONDS // 60,
            )
            raise AuthenticationFailed("opensubtitles rejected the credentials (401)")
        if status >= 500:
            raise Transient(f"opensubtitles login answered {status}")
        if not 200 <= status < 300:
            raise ApiError(f"opensubtitles login answered {status}")

        payload = _decode_json(raw)
        token = payload.get("token")
        if not isinstance(token, str) or not token:
            raise ApiError("opensubtitles login returned no token")

        state.token = token
        state.token_expires_at = now + TOKEN_TTL_SECONDS
        state.login_blocked_until = None
        base_url = payload.get("base_url")
        if isinstance(base_url, str) and base_url.strip():
            state.base_url = normalise_base_url(base_url, self._base)
            self._base = state.base_url
        user = payload.get("user")
        if isinstance(user, Mapping):
            remaining = _integer(user.get("remaining_downloads"))
            if remaining is not None:
                state.remaining = remaining
        self._store.save(state)
        self._token = token
        self._token_expires_at = state.token_expires_at
        self._log.info(
            "opensubtitles login ok (downloads remaining=%s)", state.remaining
        )
        return token

    def search(self, params: Mapping[str, Any]) -> list[dict[str, Any]]:
        """Search subtitles; `params` are the API's own query fields."""
        query = urllib.parse.urlencode(
            {key: value for key, value in params.items() if value not in (None, "")}
        )
        status, raw, _headers = self._api("GET", f"/subtitles?{query}")
        payload = _decode_json(raw)
        data = payload.get("data")
        if not isinstance(data, list):
            return []
        self._log.debug("opensubtitles search returned %d result(s)", len(data))
        return [entry for entry in data if isinstance(entry, dict)]

    def download(self, file_id: int) -> DownloadLink:
        """Spend one download: the link to the file plus the new quota."""
        status, raw, _headers = self._api(
            "POST",
            "/download",
            body={"file_id": int(file_id), "sub_format": "srt"},
            allow=(HTTP_QUOTA_EXCEEDED,),
        )
        payload = _decode_json(raw)
        remaining = _integer(payload.get("remaining"))
        reset_at = parse_reset_time(payload)

        state = self._store.load()
        if remaining is not None:
            state.remaining = remaining
        if reset_at is not None:
            state.reset_at = reset_at
        if status == HTTP_QUOTA_EXCEEDED:
            if state.remaining is None:
                state.remaining = 0
            self._store.save(state)
            self._log.warning(
                "opensubtitles has no downloads left (remaining=%s)",
                state.remaining,
            )
            raise QuotaExceeded("opensubtitles has no downloads left", reset_at=reset_at)
        self._store.save(state)

        link = payload.get("link")
        if not isinstance(link, str) or not link.strip():
            raise ApiError("opensubtitles download returned no link")
        file_name = payload.get("file_name")
        self._log.debug(
            "opensubtitles download ok (remaining=%s) for file_id=%s",
            state.remaining,
            file_id,
        )
        return DownloadLink(
            link=link.strip(),
            file_name=file_name if isinstance(file_name, str) else None,
            remaining=state.remaining,
            reset_at=reset_at,
        )

    def fetch_subtitle(self, link: str) -> bytes:
        """GET the file behind a download link (no token is sent there)."""
        if not link:
            raise ApiError("opensubtitles returned an empty download link")
        status, raw, _headers = self._send("GET", link)
        if status >= 500:
            raise Transient(f"opensubtitles file download answered {status}")
        if not 200 <= status < 300:
            raise ApiError(f"opensubtitles file download answered {status}")
        return raw

    # -- transport ---------------------------------------------------------
    def _api(
        self,
        method: str,
        path: str,
        *,
        body: Mapping[str, Any] | None = None,
        allow: tuple[int, ...] = (),
    ) -> tuple[int, bytes, Mapping[str, str]]:
        """One authenticated request with the 401/429 rules applied."""
        token = self.login()
        url = f"{self._base}{path}"
        status, raw, headers = self._send(method, url, body=body, token=token)

        if status == HTTP_TOO_MANY_REQUESTS:
            delay = _retry_after(headers)
            self._log.warning(
                "opensubtitles rate limited the request; retrying in %.1fs", delay
            )
            self._sleep(delay)
            status, raw, headers = self._send(method, url, body=body, token=token)

        if status == HTTP_UNAUTHORIZED:
            # The session token expired: log in once more and retry once.
            token = self.login(force=True)
            status, raw, headers = self._send(method, url, body=body, token=token)
            if status == HTTP_UNAUTHORIZED:
                raise AuthenticationFailed(
                    "opensubtitles rejected the session token (401)"
                )

        if status in allow or 200 <= status < 300:
            return status, raw, headers
        if status == HTTP_TOO_MANY_REQUESTS or status >= 500:
            raise Transient(f"opensubtitles answered {status}")
        raise ApiError(f"opensubtitles answered {status}")

    def _send(
        self,
        method: str,
        url: str,
        *,
        body: Mapping[str, Any] | None = None,
        token: str | None = None,
    ) -> tuple[int, bytes, Mapping[str, str]]:
        self._pace()
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {
            "Api-Key": self._api_key,
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        if token:
            headers["Authorization"] = f"Bearer {token}"
        request = urllib.request.Request(url, data=data, headers=headers, method=method)

        try:
            with self._opener(request, timeout=self._timeout) as response:
                return response.status, response.read(), _headers_of(response)
        except urllib.error.HTTPError as exc:
            try:
                raw = exc.read()
            finally:
                exc.close()
            return exc.code, raw, dict(exc.headers or {})
        except urllib.error.URLError as exc:
            raise Transient(f"cannot reach opensubtitles: {exc.reason}") from exc
        except OSError as exc:
            raise Transient(f"cannot reach opensubtitles: {exc}") from exc

    def _pace(self) -> None:
        """Keep the request rate at or below 4 per second."""
        now = self._clock()
        if self._last_request is not None and self._min_interval > 0:
            wait = self._min_interval - (now - self._last_request)
            if wait > 0:
                self._sleep(wait)
                now = self._clock()
        self._last_request = now


def _headers_of(response: Any) -> Mapping[str, str]:
    headers = getattr(response, "headers", None)
    if headers is None:
        return {}
    return {str(key).lower(): str(value) for key, value in headers.items()}


def _retry_after(headers: Mapping[str, str]) -> float:
    """`Retry-After` in seconds (only the delay form the API sends is used)."""
    raw = None
    for key, value in headers.items():
        if key.lower() == "retry-after":
            raw = value
            break
    try:
        seconds = float((raw or "").strip())
    except (TypeError, ValueError):
        return DEFAULT_RETRY_AFTER_SECONDS
    return seconds if seconds > 0 else DEFAULT_RETRY_AFTER_SECONDS


__all__ = [
    "ApiError",
    "AuthenticationFailed",
    "DEFAULT_BASE_URL",
    "DownloadLink",
    "LOGIN_BLOCK_SECONDS",
    "MIN_REQUEST_INTERVAL_SECONDS",
    "OpensubtitlesClient",
    "OpensubtitlesError",
    "QuotaExceeded",
    "TOKEN_TTL_SECONDS",
    "Transient",
    "USER_AGENT",
    "parse_reset_time",
]
