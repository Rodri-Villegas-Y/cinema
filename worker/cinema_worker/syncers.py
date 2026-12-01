"""`alass` and `ffsubsync` as subprocesses, behind an injectable runner (L36).

Two tools, two roles:

- **alass** (`alass-cli 2.0.0`) aligns a subtitle to a *reference* subtitle or
  to the subtitle tracks inside a video: `alass <reference> <in> <out>`. It
  also fixes framerate differences (25 → 23.976) and splits a film into
  segments with different offsets. On a rip without embedded subtitles it
  simply fails, which is why ffsubsync is the next step. It always runs with
  `--split-penalty` (L38): the tool's own default of `7` moved 14 of 775 cues
  of a real film by up to 61 s while the global score looked healthy.
- **ffsubsync** (`ffsubsync 0.5.1`, installed as both `ffs` and `ffsubsync`)
  aligns to the film's *speech*: `ffs <video> -i <in> -o <out>`.

Both run as argv lists through `subprocess.run` (never a shell), with
`SUBTITLE_SYNC_TIMEOUT_SECONDS` (default 900) as their time limit. A timeout
kills the child (`subprocess.run` does that) and becomes `SyncTimeout`; a
missing binary becomes `SyncUnavailable`; a non-zero exit becomes `SyncFailed`
carrying a tail of stderr. A zero exit is not enough: the output file must
exist, be non-empty, decode as UTF-8 and contain at least one cue, because a
"successful" run that produced nothing usable must not overwrite the delivered
subtitle.

`shift_srt` and `stretch_srt` are pure rewrites of the timing lines, used by
the calibration CLI and its tests.
"""

from __future__ import annotations

import math
import re
import subprocess
from pathlib import Path
from typing import Any, Callable, Sequence

from .scoring import parse_srt_cues, parse_timestamp
from .subtitle_text import MAX_SUBTITLE_BYTES

#: Binary names as installed in the image (`alass` is the CLI release).
ALASS_BINARY = "alass"
FFSUBSYNC_BINARY = "ffs"
#: A two-hour film through ffsubsync on a laptop CPU stays well under this.
DEFAULT_TIMEOUT_SECONDS = 900.0
#: How much of a tool's stderr to keep in the error message.
STDERR_TAIL = 400
#: L38: alass splits a film into segments with their own offsets, and its own
#: default (`7`) moved 14 of 775 cues by up to 61 s on a real film while the
#: global score still looked fine. `30` kept every cue within 0.31 s.
DEFAULT_ALASS_SPLIT_PENALTY = 30.0
#: alass accepts `-p/--split-penalty <0..1000>`.
MIN_SPLIT_PENALTY = 0.0
MAX_SPLIT_PENALTY = 1000.0

Runner = Callable[..., Any]

#: The same timestamp forms `scoring.parse_srt_cues` accepts.
_TIMESTAMP = re.compile(
    r"(?:(?P<hours>\d{1,4}):)?(?P<minutes>\d{1,2}):(?P<seconds>\d{1,2})"
    r"[,.](?P<millis>\d{1,3})"
)
_SRT_TIMESTAMP = re.compile(
    r"(?P<hours>\d{1,4}):(?P<minutes>\d{1,2}):(?P<seconds>\d{1,2})[,.](?P<millis>\d{1,3})"
)
_MAX_UINT64 = 1 << 63


class SyncError(Exception):
    """Base class for every failure of a sync tool."""

    def __init__(self, message: str, *, method: str = ""):
        super().__init__(message)
        self.method = method


class SyncUnavailable(SyncError):
    """The binary is not installed in this environment."""


class SyncFailed(SyncError):
    """The tool ran but failed, or produced something unusable."""


class SyncTimeout(SyncError):
    """The tool did not finish within the configured limit (it was killed)."""


def split_penalty_text(value: float | int | str) -> str:
    """`30` → `"30"`, `12.5` → `"12.5"`, out-of-range clamped into 0–1000."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        number = DEFAULT_ALASS_SPLIT_PENALTY
    if not math.isfinite(number):
        number = DEFAULT_ALASS_SPLIT_PENALTY
    number = max(MIN_SPLIT_PENALTY, min(number, MAX_SPLIT_PENALTY))
    return f"{number:g}"


def run_alass(
    video: str | Path,
    srt_in: str | Path,
    srt_out: str | Path,
    *,
    runner: Runner | None = None,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    split_penalty: float = DEFAULT_ALASS_SPLIT_PENALTY,
) -> str:
    """Align `srt_in` to the `video` with alass; return the synced text.

    `--split-penalty` (L38) keeps alass from cutting the film into segments
    with independent offsets: with its own default the global metrics looked
    fine while a handful of cues were a minute away from the rest.
    """
    argv = [
        ALASS_BINARY,
        "--split-penalty",
        split_penalty_text(split_penalty),
        str(video),
        str(srt_in),
        str(srt_out),
    ]
    return _run("alass", argv, srt_out, runner=runner, timeout=timeout)


def run_ffsubsync(
    video: str | Path,
    srt_in: str | Path,
    srt_out: str | Path,
    *,
    runner: Runner | None = None,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
) -> str:
    """Sync `srt_in` to the `video`'s speech with ffsubsync; return the text."""
    argv = [
        FFSUBSYNC_BINARY,
        str(video),
        "-i",
        str(srt_in),
        "-o",
        str(srt_out),
    ]
    return _run("ffsubsync", argv, srt_out, runner=runner, timeout=timeout)


def _run(
    method: str,
    argv: Sequence[str],
    srt_out: str | Path,
    *,
    runner: Runner | None,
    timeout: float,
) -> str:
    """Run one sync tool and return its validated output text."""
    execute = runner or subprocess.run
    try:
        completed = execute(argv, capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise SyncTimeout(
            f"{method} took longer than {float(timeout):.0f}s", method=method
        ) from exc
    except FileNotFoundError as exc:
        raise SyncUnavailable(f"{method} is not installed", method=method) from exc
    except OSError as exc:
        raise SyncFailed(
            f"{method} could not start: {exc}", method=method
        ) from exc

    returncode = getattr(completed, "returncode", 0)
    if returncode:
        detail = _text(getattr(completed, "stderr", "")) or _text(
            getattr(completed, "stdout", "")
        )
        raise SyncFailed(
            f"{method} exited {returncode}: {_tail(detail)}", method=method
        )
    return read_synced_subtitle(method, srt_out)


def read_synced_subtitle(method: str, path: str | Path) -> str:
    """Read a tool's output file, refusing anything that is not a subtitle."""
    target = Path(path)
    try:
        size = target.stat().st_size
    except OSError as exc:
        raise SyncFailed(
            f"{method} produced no output file ({exc})", method=method
        ) from exc
    if size <= 0 or size > MAX_SUBTITLE_BYTES:
        raise SyncFailed(
            f"{method} produced an unusable output file ({size} bytes)", method=method
        )
    try:
        text = target.read_bytes().decode("utf-8")
    except OSError as exc:
        raise SyncFailed(
            f"{method} output is unreadable ({exc})", method=method
        ) from exc
    except UnicodeDecodeError as exc:
        raise SyncFailed(
            f"{method} output is not valid utf-8 ({exc})", method=method
        ) from exc
    if not parse_srt_cues(text):
        raise SyncFailed(f"{method} output has no cues", method=method)
    return text


def _text(value: Any) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value or "")


def _tail(text: str, limit: int = STDERR_TAIL) -> str:
    compact = " ".join(text.split())
    return compact[-limit:]


# -- pure SRT rewrites -----------------------------------------------------


def timestamp_to_millis(text: str) -> int | None:
    """`00:01:02,250` → `62250` (tolerant of `.` and a missing hour part)."""
    seconds = parse_timestamp(text)
    return None if seconds is None else int(round(seconds * 1000))


def millis_to_timestamp(milliseconds: int) -> str:
    """`62250` → `00:01:02,250` (SRT form; hours grow beyond two digits)."""
    value = max(0, int(milliseconds))
    hours, rest = divmod(value, 3_600_000)
    minutes, rest = divmod(rest, 60_000)
    seconds, millis = divmod(rest, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"


def _rewrite_timings(text: str, transform: Callable[[int], int]) -> str:
    """Apply `transform` to every timestamp on every `-->` line."""
    if not isinstance(text, str) or "-->" not in text:
        return text
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    for index, line in enumerate(lines):
        if "-->" not in line:
            continue
        replaced: list[int] = []

        def substitute(match: re.Match[str]) -> str:
            value = timestamp_to_millis(match.group(0))
            if value is None:
                return match.group(0)
            shifted = max(0, min(transform(value), _MAX_UINT64))
            replaced.append(shifted)
            return millis_to_timestamp(shifted)

        new_line = _SRT_TIMESTAMP.sub(substitute, line)
        if len(replaced) == 2 and replaced[1] < replaced[0]:
            # Clamping must never produce a backwards cue.
            new_line = _SRT_TIMESTAMP.sub(
                lambda match: millis_to_timestamp(replaced[0]), new_line
            )
        lines[index] = new_line
    return "\n".join(lines)


def shift_srt(text: str, seconds: float) -> str:
    """Move every cue by `seconds` (positive = later, negatives clamp at 0)."""
    offset = int(round(float(seconds) * 1000))
    return _rewrite_timings(text, lambda millis: millis + offset)


def stretch_srt(text: str, factor: float) -> str:
    """Scale every timestamp by `factor` (25/23.976 turns film-speed subs)."""
    scale = float(factor)
    if not scale > 0:
        raise ValueError("factor must be positive")
    return _rewrite_timings(text, lambda millis: int(round(millis * scale)))


__all__ = [
    "ALASS_BINARY",
    "DEFAULT_ALASS_SPLIT_PENALTY",
    "DEFAULT_TIMEOUT_SECONDS",
    "FFSUBSYNC_BINARY",
    "MAX_SPLIT_PENALTY",
    "MIN_SPLIT_PENALTY",
    "millis_to_timestamp",
    "read_synced_subtitle",
    "run_alass",
    "run_ffsubsync",
    "shift_srt",
    "split_penalty_text",
    "stretch_srt",
    "SyncError",
    "SyncFailed",
    "SyncTimeout",
    "SyncUnavailable",
    "timestamp_to_millis",
]
