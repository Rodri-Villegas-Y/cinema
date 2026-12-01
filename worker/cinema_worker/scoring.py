"""Does this subtitle fit this film? (T12, design L36.)

The validator cannot trust release names and cannot afford to spend the daily
OpenSubtitles allowance on guesses, so it measures the subtitle against the
film's own speech:

- `overlap` — share of *cue* time that has speech under it (a subtitle that
  talks during silence is wrong, or is for another cut);
- `coverage` — share of *speech* time covered by a cue (a subtitle that misses
  half the dialogue is incomplete);
- `f1` — their harmonic mean, the single number to threshold;
- `best_lag_s` — the shift that aligns the subtitle best, from the
  cross-correlation of the speech timeline and the cue-activity signal over
  ±`DEFAULT_MAX_LAG_S`; positive means the cues must move later;
- `peak_ratio` — correlation at the best lag over correlation at lag 0, a
  cheap "is there a real peak?" indicator.

Both signals are 30 ms frames (what `vad.speech_timeline` produces). The
cross-correlation runs on bit-packed frames (`int.bit_count`), which is exact
and fast enough for a two-hour film without numpy: 4001 lags × 240 000 bits
takes tens of milliseconds, so the same code runs on the host and in the image.

The global metric cannot see a tool that moves *blocks* of cues: on a real
film alass (with its default split penalty) left f1 and the lag looking fine
while 14 of 775 cues sat up to 61 s away (L38). `shift_deviation` closes that
hole: it pairs the cues of a tool's input and output and counts the ones that
are far from the median shift. Both rules are pure: `shift_deviation` only
needs the two texts.

Pure: no I/O, no logging, no subprocesses.
"""

from __future__ import annotations

import re
import statistics
from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Sequence

#: The frame length the VAD produces (webrtcvad accepts 10/20/30 ms).
DEFAULT_FRAME_MS = 30
#: How far the subtitle may be off before the correlation search gives up.
DEFAULT_MAX_LAG_S = 60.0
#: Below this f1 the subtitle is considered wrong, not just late (calibrated).
DEFAULT_MIN_SCORE = 0.30
#: A subtitle that still needs a shift larger than this is rejected.
DEFAULT_MAX_ABS_LAG_S = 0.5
#: A cue that ended up further than this from the median shift moved alone (L38).
DEFAULT_MOVE_TOLERANCE_S = 1.0
#: Share of independently moved cues a synced variant may have (L38).
DEFAULT_MAX_MOVED_FRACTION = 0.005

#: `HH:MM:SS,mmm`, `HH:MM:SS.mmm`, `MM:SS.mmm`; hours optional (WebVTT).
_TIMESTAMP = re.compile(
    r"(?:(?P<hours>\d{1,4}):)?(?P<minutes>\d{1,2}):(?P<seconds>\d{1,2})"
    r"[,.](?P<millis>\d{1,3})"
)
#: The timing arrow of SRT/WebVTT (`-->` with any surrounding spaces).
_ARROW = "-->" 
#: `X1:040 X2:600 …` positioning hints some players write after the arrow.
_POSITION_HINT = re.compile(r"\b[XY][12]:\d+")


def parse_timestamp(text: str) -> float | None:
    """`00:01:02,250` → `62.25`; `None` when the text is not a timestamp."""
    match = _TIMESTAMP.search(text)
    if match is None:
        return None
    hours = int(match.group("hours") or 0)
    minutes = int(match.group("minutes"))
    seconds = int(match.group("seconds"))
    millis = int(match.group("millis").ljust(3, "0"))
    return hours * 3600 + minutes * 60 + seconds + millis / 1000


def parse_srt_cues(text: str) -> list[tuple[float, float]]:
    """Every cue timing of an SRT/WebVTT document, in file order.

    Tolerant on purpose (real files come from everywhere): a BOM, CRLF, `.` or
    `,` millis, a missing cue number, the number glued to the time line,
    position hints after the end time, `MM:SS.mmm` (WebVTT). A timing line
    whose end is before its start is dropped: it carries no usable range.
    """
    if not isinstance(text, str) or not text:
        return []
    if text.startswith("\ufeff"):
        text = text[1:]

    cues: list[tuple[float, float]] = []
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if _ARROW not in line:
            continue
        left, _, right = line.partition(_ARROW)
        start = _last_timestamp(left)
        end = _first_timestamp(_POSITION_HINT.sub(" ", right))
        if start is None or end is None or end < start:
            continue
        cues.append((start, end))
    return cues


def _last_timestamp(text: str) -> float | None:
    """The last timestamp of a string (the start time of a cue line)."""
    found = None
    for match in _TIMESTAMP.finditer(text):
        value = parse_timestamp(match.group(0))
        if value is not None:
            found = value
    return found


def _first_timestamp(text: str) -> float | None:
    match = _TIMESTAMP.search(text)
    return None if match is None else parse_timestamp(match.group(0))


def cue_activity(
    cues: Iterable[tuple[float, float]], frames: int, *, frame_ms: int = DEFAULT_FRAME_MS
) -> bytearray:
    """1 frame byte per frame the cues cover (any overlap marks the frame).

    A cue boundary snaps to the nearest frame, the same convention
    `vad.speech_timeline` uses, so a subtitle that matches a burst exactly
    scores a perfect 1.0 instead of losing a frame at each edge. Cue time past
    the end of the timeline is dropped (clipped), never counted as missing.
    """
    activity = bytearray(max(int(frames), 0))
    if not activity:
        return activity
    scale = 1000.0 / float(frame_ms)
    for start, end in cues:
        first = max(0, int(round(start * scale)))
        last = min(len(activity), int(round(end * scale)))
        if last <= first:
            continue
        activity[first:last] = b"\1" * (last - first)
    return activity


def _as_flags(speech: Any) -> bytes:
    """Accept a `bytearray`, `bytes`, list, or numpy array of 0/1 flags."""
    if speech is None:
        return b""
    if isinstance(speech, (bytes, bytearray, memoryview)):
        return bytes(speech)
    if hasattr(speech, "tobytes"):  # numpy array of uint8
        return bytes(speech.tobytes())
    return bytes(1 if flag else 0 for flag in speech)


def _pack_bits(flags: bytes) -> int:
    """Bit `i` of the result is frame `i` (little-endian byte packing)."""
    packed = bytearray((len(flags) + 7) // 8)
    for index, flag in enumerate(flags):
        if flag:
            packed[index >> 3] |= 1 << (index & 7)
    return int.from_bytes(bytes(packed), "little")


def _best_lag(
    speech_bits: int,
    cue_bits: int,
    frames: int,
    max_lag_frames: int,
) -> tuple[int, int, int]:
    """`(lag, score at lag, score at lag 0)` of the bit cross-correlation.

    `score(lag) = Σ speech[i] × cue[i − lag]`, so a positive `lag` means the
    cues are *early* and must move later. Ties prefer the smaller |lag| so a
    perfect subtitle always reports 0.
    """
    mask = (1 << frames) - 1
    at_zero = (speech_bits & cue_bits).bit_count()
    best_lag = 0
    best_score = at_zero
    for lag in range(1, max_lag_frames + 1):
        for direction in (1, -1):
            shifted = (
                ((cue_bits << lag) & mask) if direction > 0 else (cue_bits >> lag)
            )
            score = (speech_bits & shifted).bit_count()
            if score > best_score:
                best_lag, best_score = direction * lag, score
    return best_lag, best_score, at_zero


def analyse(
    cues: Sequence[tuple[float, float]],
    speech: Any,
    frame_ms: int = DEFAULT_FRAME_MS,
    max_lag_s: float = DEFAULT_MAX_LAG_S,
) -> dict[str, float]:
    """Measure how well `cues` fit the speech timeline (see module docstring)."""
    frame_ms = int(frame_ms) if int(frame_ms) > 0 else DEFAULT_FRAME_MS
    flags = _as_flags(speech)
    frames = len(flags)
    speech_frames = sum(1 for flag in flags if flag)
    cue_list = list(cues or ())

    metrics: dict[str, float] = {
        "overlap": 0.0,
        "coverage": 0.0,
        "f1": 0.0,
        "best_lag_s": 0.0,
        "peak_ratio": 0.0,
        "cue_count": float(len(cue_list)),
        "speech_ratio": (speech_frames / frames) if frames else 0.0,
    }
    if not frames or not cue_list or not speech_frames:
        return metrics

    activity = cue_activity(cue_list, frames, frame_ms=frame_ms)
    cue_frames = sum(1 for flag in activity if flag)
    if not cue_frames:
        return metrics

    speech_bits = _pack_bits(flags)
    cue_bits = _pack_bits(bytes(activity))
    overlap_frames = (speech_bits & cue_bits).bit_count()

    overlap = overlap_frames / cue_frames
    coverage = overlap_frames / speech_frames
    f1 = (2 * overlap * coverage / (overlap + coverage)) if (overlap + coverage) else 0.0

    max_lag_frames = min(
        frames, max(0, int(round(abs(float(max_lag_s)) * 1000 / frame_ms)))
    )
    lag, score, at_zero = _best_lag(speech_bits, cue_bits, frames, max_lag_frames)

    metrics.update(
        {
            "overlap": round(overlap, 6),
            "coverage": round(coverage, 6),
            "f1": round(f1, 6),
            "best_lag_s": round(lag * frame_ms / 1000.0, 6),
            "peak_ratio": round(score / at_zero, 6) if at_zero else 0.0,
        }
    )
    return metrics


@dataclass(frozen=True)
class ShiftDeviation:
    """How far one sync tool moved individual cues from its own median shift.

    `total` is the number of paired cues, `median_shift` the middle per-cue
    shift in seconds and `moved` how many cues sit further than the tolerance
    from it. `mismatch` means the two texts cannot be paired at all (a
    different cue count), so no deviation was computed.
    """

    total: int
    median_shift: float
    moved: int
    mismatch: bool = False

    @property
    def fraction(self) -> float:
        """Share of cues that moved independently (0.0 when nothing paired)."""
        return (self.moved / self.total) if self.total > 0 else 0.0


def shift_deviation(
    input_text: str,
    output_text: str,
    tolerance_s: float = DEFAULT_MOVE_TOLERANCE_S,
) -> ShiftDeviation:
    """Compare the cue timings of two subtitle texts, cue by cue (L38).

    A sync tool is expected to move the whole subtitle (or to stretch it), so
    every cue should share roughly the same shift: a cue that lands more than
    `tolerance_s` away from the *median* shift was moved independently from the
    others, and a tool that does that is not trusted without ground truth.
    Only the start times are compared; the pairing is by order, so a changed
    cue count is reported as `mismatch` instead of a bogus deviation.
    """
    before = parse_srt_cues(input_text)
    after = parse_srt_cues(output_text)
    if len(before) != len(after):
        return ShiftDeviation(0, 0.0, 0, mismatch=True)
    if not before:
        return ShiftDeviation(0, 0.0, 0)

    shifts = [
        round(new_start - old_start, 3)
        for (old_start, _old_end), (new_start, _new_end) in zip(before, after)
    ]
    median_shift = round(float(statistics.median(shifts)), 3)
    tolerance = abs(float(tolerance_s))
    moved = sum(1 for shift in shifts if abs(shift - median_shift) > tolerance)
    return ShiftDeviation(len(shifts), median_shift, moved)


def accept(
    metrics: Mapping[str, Any] | None,
    min_score: float = DEFAULT_MIN_SCORE,
    max_abs_lag: float = DEFAULT_MAX_ABS_LAG_S,
) -> bool:
    """The accept rule (L36): close enough in time and close enough in shape."""
    if not isinstance(metrics, Mapping):
        return False
    score = metrics.get("f1")
    lag = metrics.get("best_lag_s")
    if not isinstance(score, (int, float)) or not isinstance(lag, (int, float)):
        return False
    return float(score) >= float(min_score) and abs(float(lag)) <= float(max_abs_lag)


__all__ = [
    "accept",
    "analyse",
    "cue_activity",
    "DEFAULT_FRAME_MS",
    "DEFAULT_MAX_ABS_LAG_S",
    "DEFAULT_MAX_LAG_S",
    "DEFAULT_MAX_MOVED_FRACTION",
    "DEFAULT_MIN_SCORE",
    "DEFAULT_MOVE_TOLERANCE_S",
    "parse_srt_cues",
    "parse_timestamp",
    "ShiftDeviation",
    "shift_deviation",
]
