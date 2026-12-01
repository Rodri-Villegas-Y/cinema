"""Worker configuration, read from the environment (contract L22).

Every value has a container-friendly default so `docker compose up worker`
works with nothing but `BACKEND_URL` and the token file.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping

DEFAULT_BACKEND_URL = "http://backend:8080"
DEFAULT_TOKEN_FILE = "/data/worker.token"
DEFAULT_LANGUAGES = "es"
DEFAULT_POLL_SECONDS = 10.0
DEFAULT_LIBRARY_DIR = "/library"
#: Worker-owned state: quota/login file + the download cache (compose volume).
DEFAULT_STATE_DIR = "/state"
#: The public OpenSubtitles API; `OPENSUBTITLES_BASE_URL` overrides it (tests).
DEFAULT_OPENSUBTITLES_BASE_URL = "https://api.opensubtitles.com/api/v1"


def parse_languages(value: str | Iterable[str] | None) -> tuple[str, ...]:
    """Normalise a language list: lower-case, dedupe, keep the given order.

    Accepts the comma-separated env form (`"ES, en"`) as well as the list the
    backend sends in a job (`["es"]`). Empty input means "no preference".
    """
    if value is None:
        items: Iterable[str] = ()
    elif isinstance(value, str):
        items = value.split(",")
    else:
        items = value

    codes: list[str] = []
    for item in items:
        if not isinstance(item, str):
            continue
        code = item.strip().lower()
        if code and code not in codes:
            codes.append(code)
    return tuple(codes)


def _positive_seconds(value: str | None, default: float) -> float:
    """`WORKER_POLL_SECONDS`, tolerating blanks and nonsense."""
    try:
        seconds = float((value or "").strip())
    except (TypeError, ValueError):
        return default
    if not math.isfinite(seconds) or seconds <= 0:
        return default
    return seconds


@dataclass(frozen=True)
class Config:
    """Resolved worker settings."""

    backend_url: str = DEFAULT_BACKEND_URL
    #: Empty means "read `worker_token_file`" — the backend generates it.
    worker_token: str | None = None
    worker_token_file: Path = Path(DEFAULT_TOKEN_FILE)
    languages: tuple[str, ...] = (DEFAULT_LANGUAGES,)
    poll_seconds: float = DEFAULT_POLL_SECONDS
    library_dir: Path = Path(DEFAULT_LIBRARY_DIR)
    #: Quota/login file and the download cache live here (`worker-state`).
    state_dir: Path = Path(DEFAULT_STATE_DIR)
    #: OpenSubtitles credentials; all three must be set for the source to run.
    opensubtitles_api_key: str | None = None
    opensubtitles_username: str | None = None
    opensubtitles_password: str | None = None
    opensubtitles_base_url: str = DEFAULT_OPENSUBTITLES_BASE_URL

    @property
    def opensubtitles_configured(self) -> bool:
        """True when the API key, the username and the password are all set."""
        return bool(
            self.opensubtitles_api_key
            and self.opensubtitles_username
            and self.opensubtitles_password
        )

    @property
    def token_source(self) -> str:
        """Where the bearer token comes from, for the startup log line."""
        return "env" if self.worker_token else str(self.worker_token_file)


def load_config(env: Mapping[str, str] | None = None) -> Config:
    """Build a `Config` from `env` (defaults to `os.environ`)."""
    values = os.environ if env is None else env

    def text(name: str) -> str:
        return (values.get(name) or "").strip()

    backend_url = text("BACKEND_URL") or DEFAULT_BACKEND_URL
    languages = parse_languages(text("SUBTITLE_LANGUAGES")) or parse_languages(
        DEFAULT_LANGUAGES
    )

    return Config(
        backend_url=backend_url.rstrip("/"),
        worker_token=text("WORKER_TOKEN") or None,
        worker_token_file=Path(text("WORKER_TOKEN_FILE") or DEFAULT_TOKEN_FILE),
        languages=languages,
        poll_seconds=_positive_seconds(
            values.get("WORKER_POLL_SECONDS"), DEFAULT_POLL_SECONDS
        ),
        library_dir=Path(text("LIBRARY_DIR") or DEFAULT_LIBRARY_DIR),
        state_dir=Path(text("STATE_DIR") or DEFAULT_STATE_DIR),
        opensubtitles_api_key=text("OPENSUBTITLES_API_KEY") or None,
        opensubtitles_username=text("OPENSUBTITLES_USERNAME") or None,
        opensubtitles_password=text("OPENSUBTITLES_PASSWORD") or None,
        opensubtitles_base_url=(
            text("OPENSUBTITLES_BASE_URL") or DEFAULT_OPENSUBTITLES_BASE_URL
        ).rstrip("/"),
    )
