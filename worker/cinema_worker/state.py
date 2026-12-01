"""Worker-owned state: the OpenSubtitles quota/login file and the download cache.

Everything here lives in `STATE_DIR` (compose mounts the `worker-state` Docker
volume at `/state`), never on the Windows bind mount:

    /state/opensubtitles.json          token, expiry, quota (mode 600)
    /state/cache/opensubtitles/<file_id>.srt   every downloaded raw file

Writes are atomic (temp file in the same directory + rename), so a container
that is killed mid-write never leaves a truncated state file or subtitle, and
a reader never sees a half-written one.
"""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass, fields
from pathlib import Path
from typing import Any, Mapping

#: Default location, matching the compose volume (`worker-state:/state`).
DEFAULT_STATE_DIR = Path("/state")
#: The single state file of the OpenSubtitles source.
STATE_FILENAME = "opensubtitles.json"
#: Sub-directory of the per-file download cache.
CACHE_SUBDIR = Path("cache") / "opensubtitles"
#: Delivered subtitles must be readable by the backend (which serves them).
SUBTITLE_FILE_MODE = 0o644
#: The state file holds the API session token: owner-only.
STATE_FILE_MODE = 0o600


def atomic_write_bytes(
    path: str | os.PathLike[str], data: bytes, *, mode: int = SUBTITLE_FILE_MODE
) -> None:
    """Write `data` to `path` atomically, creating parent directories."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile(
        mode="wb",
        dir=str(target.parent),
        prefix=f".{target.name}.",
        suffix=".tmp",
        delete=False,
    )
    temporary = Path(handle.name)
    try:
        with handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, target)
    except BaseException:
        try:
            temporary.unlink()
        except OSError:
            pass
        raise


def atomic_write_text(
    path: str | os.PathLike[str], text: str, *, mode: int = SUBTITLE_FILE_MODE
) -> None:
    """Write UTF-8 text atomically (`atomic_write_bytes` with an encoding)."""
    atomic_write_bytes(path, text.encode("utf-8"), mode=mode)


def read_json(path: str | os.PathLike[str]) -> dict[str, Any]:
    """Parse a JSON object file; a missing or broken file reads as `{}`."""
    try:
        raw = Path(path).read_text(encoding="utf-8")
    except OSError:
        return {}
    try:
        payload = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return payload if isinstance(payload, dict) else {}


def write_json(
    path: str | os.PathLike[str], payload: Mapping[str, Any], *, mode: int = STATE_FILE_MODE
) -> None:
    """Serialise `payload` to JSON and write it atomically."""
    text = json.dumps(payload, indent=2, sort_keys=True) + "\n"
    atomic_write_text(path, text, mode=mode)


@dataclass
class OpensubtitlesState:
    """Everything the OpenSubtitles source remembers between runs."""

    #: Session token from `POST /login`.
    token: str | None = None
    #: Epoch seconds after which the token is refreshed (24 h).
    token_expires_at: float | None = None
    #: Base URL the login response told us to use.
    base_url: str | None = None
    #: Downloads left today (from the last login/download response).
    remaining: int | None = None
    #: Epoch seconds when `remaining` goes back to the daily allowance.
    reset_at: float | None = None
    #: Credentials were rejected: do not retry before this epoch (1 h).
    login_blocked_until: float | None = None

    @classmethod
    def from_dict(cls, payload: Mapping[str, Any]) -> "OpensubtitlesState":
        """Build a state, ignoring fields this version does not know."""
        values: dict[str, Any] = {}
        for field in fields(cls):
            if field.name not in payload:
                continue
            value = payload[field.name]
            if field.name == "token" or field.name == "base_url":
                values[field.name] = value if isinstance(value, str) and value else None
            else:
                values[field.name] = (
                    float(value) if isinstance(value, (int, float)) else None
                )
        return cls(**values)

    def to_dict(self) -> dict[str, Any]:
        return {field.name: getattr(self, field.name) for field in fields(self)}


class StateStore:
    """Reads and writes the state file and the download cache."""

    def __init__(
        self,
        state_dir: str | os.PathLike[str] = DEFAULT_STATE_DIR,
        *,
        filename: str = STATE_FILENAME,
    ) -> None:
        self.state_dir = Path(state_dir)
        self.path = self.state_dir / filename

    @property
    def cache_dir(self) -> Path:
        return self.state_dir / CACHE_SUBDIR

    def load(self) -> OpensubtitlesState:
        return OpensubtitlesState.from_dict(read_json(self.path))

    def save(self, state: OpensubtitlesState) -> None:
        write_json(self.path, state.to_dict(), mode=STATE_FILE_MODE)

    # -- download cache (L24 rule 4) ---------------------------------------
    def cache_path(self, file_id: int | str) -> Path:
        return self.cache_dir / f"{int(file_id)}.srt"

    def cached(self, file_id: int | str) -> Path | None:
        """The cached file for `file_id`, or `None` when it is absent/empty."""
        try:
            path = self.cache_path(file_id)
        except (TypeError, ValueError):
            return None
        try:
            return path if path.is_file() and path.stat().st_size > 0 else None
        except OSError:
            return None

    def store_cache(
        self, file_id: int | str, data: bytes, *, mode: int = SUBTITLE_FILE_MODE
    ) -> Path:
        """Keep the raw download so the quota is never paid twice."""
        path = self.cache_path(file_id)
        atomic_write_bytes(path, data, mode=mode)
        return path


__all__ = [
    "CACHE_SUBDIR",
    "DEFAULT_STATE_DIR",
    "OpensubtitlesState",
    "STATE_FILE_MODE",
    "STATE_FILENAME",
    "SUBTITLE_FILE_MODE",
    "StateStore",
    "atomic_write_bytes",
    "atomic_write_text",
    "read_json",
    "write_json",
]
