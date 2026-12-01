"""The candidate verdict: keep it, sync it, or reject it (T12, design L36).

One candidate is downloaded (one unit of the daily OpenSubtitles allowance), so
the decision has to be cheap, deterministic and explainable:

1. analyse the raw download against the film's speech
   (`scoring.analyse` over the `vad` timeline): well synced? → accept as-is;
2. otherwise `alass` (it also fixes framerate drift and splits a film into
   segments, always with `--split-penalty 30`, see L38), analyse its output;
   good? → accept **its** text;
3. otherwise `ffsubsync`, analyse; good? → accept its text;
4. accept the best variant that passes the rule, and know the best score of
   the ones that did not (that number goes into the result `detail` so a
   threshold can be calibrated on real films);
5. nothing acceptable → reject, and the stage tries the next candidate.

Only the *accepted* text is written next to the media; the raw download stays
in `STATE_DIR/cache/opensubtitles`. The tools write into a throwaway directory
under `STATE_DIR` (never next to the film), which is removed afterwards.

Failures split in two:

- a sync tool that is missing, fails or times out is just "this variant is not
  available" (logged, next method tried);
- a variant that *moved cues independently* is treated the same way (L38): the
  speech metric cannot see a tool that re-times blocks of cues while keeping
  the global offset right, so `scoring.shift_deviation` compares the tool's
  input and output cue by cue and the variant is dropped when too many cues
  sit far from the median shift. The reason goes into the verdict `detail`
  (and therefore into the per-candidate log line);
- a broken VAD toolchain (`VadError`) is not the candidate's fault, so it
  propagates: the stage falls back to the T11 "looks like SRT" validation for
  the whole job instead of rejecting good subtitles.
"""

from __future__ import annotations

import logging
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Mapping

from .scoring import (
    DEFAULT_FRAME_MS,
    DEFAULT_MAX_ABS_LAG_S,
    DEFAULT_MAX_MOVED_FRACTION,
    DEFAULT_MIN_SCORE,
    DEFAULT_MOVE_TOLERANCE_S,
    accept,
    analyse,
    parse_srt_cues,
    shift_deviation,
)
from .state import SUBTITLE_FILE_MODE, atomic_write_text
from .subtitle_text import decode_subtitle
from .syncers import (
    DEFAULT_ALASS_SPLIT_PENALTY,
    DEFAULT_TIMEOUT_SECONDS,
    SyncError,
    SyncUnavailable,
    run_alass,
    run_ffsubsync,
)
from .vad import DEFAULT_AGGRESSIVENESS, speech_timeline

#: Method names, in the order the validator tries them (cheapest first).
METHOD_ASIS = "as-is"
METHOD_ALASS = "alass"
METHOD_FFSUBSYNC = "ffsubsync"
SYNC_METHODS = (METHOD_ALASS, METHOD_FFSUBSYNC)

#: `speech(video_path)` → the film's speech timeline (cached by `vad`).
SpeechProvider = Callable[[Path], Any]
#: A `subprocess.run`-compatible callable for the sync tools.
Runner = Callable[..., Any]


@dataclass(frozen=True)
class Verdict:
    """What to do with one downloaded candidate.

    `accepted` + `text` is the subtitle to deliver (`text` is the *synced* one
    when a tool fixed it); `metrics` describes that text. `score_before` is the
    raw download's f1 and `method` says what produced the accepted text.
    """

    accepted: bool
    text: str | None
    detail: str
    metrics: Mapping[str, float] | None = None
    score_before: float | None = None
    method: str = METHOD_ASIS
    score_after: float | None = None


class SyncValidator:
    """Turns "this candidate" into a `Verdict` (see the module docstring)."""

    def __init__(
        self,
        *,
        speech: SpeechProvider | None = None,
        state_dir: str | os.PathLike[str] | None = None,
        min_score: float = DEFAULT_MIN_SCORE,
        max_abs_lag: float = DEFAULT_MAX_ABS_LAG_S,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        aggressiveness: int = DEFAULT_AGGRESSIVENESS,
        frame_ms: int = DEFAULT_FRAME_MS,
        split_penalty: float = DEFAULT_ALASS_SPLIT_PENALTY,
        max_moved_fraction: float = DEFAULT_MAX_MOVED_FRACTION,
        move_tolerance: float = DEFAULT_MOVE_TOLERANCE_S,
        runner: Runner | None = None,
        popen: Callable[..., Any] | None = None,
        work_dir: str | os.PathLike[str] | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self._min_score = float(min_score)
        self._max_abs_lag = float(max_abs_lag)
        self._timeout = float(timeout)
        self._aggressiveness = int(aggressiveness)
        self._frame_ms = int(frame_ms)
        self._split_penalty = float(split_penalty)
        self._max_moved_fraction = float(max_moved_fraction)
        self._move_tolerance = float(move_tolerance)
        self._runner = runner
        self._popen = popen
        self._state_dir = None if state_dir is None else Path(state_dir)
        self._work_dir = None if work_dir is None else Path(work_dir)
        self._log = logger or logging.getLogger("cinema_worker.sync")
        self._speech: SpeechProvider = speech or self._default_speech

    # -- settings, for logs and the CLI ------------------------------------
    @property
    def min_score(self) -> float:
        return self._min_score

    @property
    def max_abs_lag(self) -> float:
        return self._max_abs_lag

    @property
    def split_penalty(self) -> float:
        return self._split_penalty

    @property
    def max_moved_fraction(self) -> float:
        return self._max_moved_fraction

    # -- pipeline hook -----------------------------------------------------
    def __call__(self, video: str | Path, subtitle: str | Path) -> Verdict:
        """Analyse `subtitle` for `video` and decide what to deliver."""
        video_path = Path(video)
        raw_text = decode_subtitle(Path(subtitle).read_bytes())

        metrics = self._analyse(video_path, raw_text)
        score_before = float(metrics.get("f1") or 0.0)
        self._log.debug(
            "candidate %s: score=%.3f lag=%+.3fs",
            Path(subtitle).name,
            score_before,
            float(metrics.get("best_lag_s") or 0.0),
        )
        if self._passes(metrics):
            return Verdict(
                accepted=True,
                text=raw_text,
                detail=f"already in sync (score {score_before:.2f})",
                metrics=metrics,
                score_before=score_before,
                method=METHOD_ASIS,
                score_after=score_before,
            )

        best_method = METHOD_ASIS
        best_score = score_before
        best_metrics = metrics
        best_text: str | None = None
        #: Why a tool's output was thrown away (L38 guard); part of the detail.
        notes: list[str] = []

        for method in SYNC_METHODS:
            synced = self._sync(method, video_path, subtitle, raw_text, notes)
            if synced is None:
                continue
            synced_metrics = self._analyse(video_path, synced)
            score = float(synced_metrics.get("f1") or 0.0)
            if score > best_score:
                best_method, best_score = method, score
                best_metrics, best_text = synced_metrics, synced
            if self._passes(synced_metrics):
                return Verdict(
                    accepted=True,
                    text=synced,
                    detail=_detail(
                        f"{method} sync (score {score_before:.2f} → {score:.2f})",
                        notes,
                    ),
                    metrics=synced_metrics,
                    score_before=score_before,
                    method=method,
                    score_after=score,
                )

        return Verdict(
            accepted=False,
            text=None,
            detail=_detail(f"best score {best_score:.2f} ({best_method})", notes),
            metrics=best_metrics,
            score_before=score_before,
            method=best_method,
            score_after=best_score,
        )

    # -- pieces ------------------------------------------------------------
    def _default_speech(self, video: Path):
        return speech_timeline(
            video,
            state=self._state_dir,
            aggressiveness=self._aggressiveness,
            frame_ms=self._frame_ms,
            timeout=self._timeout,
            popen=self._popen,
            logger=self._log,
        )

    def _analyse(self, video: Path, text: str) -> dict[str, float]:
        return analyse(
            parse_srt_cues(text),
            self._speech(video),
            frame_ms=self._frame_ms,
        )

    def _passes(self, metrics: Mapping[str, Any]) -> bool:
        return accept(
            metrics, min_score=self._min_score, max_abs_lag=self._max_abs_lag
        )

    def _sync(
        self,
        method: str,
        video: Path,
        subtitle: Path,
        raw_text: str,
        notes: list[str],
    ) -> str | None:
        """Run one tool in a throwaway dir; `None` when it cannot help."""
        with self._working_directory() as directory:
            work = Path(directory)
            srt_in = work / "input.srt"
            srt_out = work / f"{method}.srt"
            atomic_write_text(srt_in, raw_text, mode=SUBTITLE_FILE_MODE)
            run = run_alass if method == METHOD_ALASS else run_ffsubsync
            extra = {"split_penalty": self._split_penalty} if run is run_alass else {}
            try:
                synced = run(
                    video,
                    srt_in,
                    srt_out,
                    runner=self._runner,
                    timeout=self._timeout,
                    **extra,
                )
            except SyncUnavailable:
                self._log.debug("%s is not installed; skipping it", method)
                return None
            except SyncError as exc:
                self._log.warning(
                    "%s could not sync %s: %s", method, subtitle.name, exc
                )
                return None
            return self._guard(method, raw_text, synced, notes)

    def _guard(
        self, method: str, raw_text: str, synced: str, notes: list[str]
    ) -> str | None:
        """Throw away a variant that moved cues independently (L38).

        The speech metric cannot see it: on a real film alass left f1 and the
        lag looking healthy while a handful of cues sat a minute away from the
        rest. A tool that re-timed blocks by itself is not trusted without
        ground truth, so the variant is dropped exactly like a failed run and
        the next method gets its chance.
        """
        deviation = shift_deviation(
            raw_text, synced, tolerance_s=self._move_tolerance
        )
        if deviation.mismatch:
            reason = f"{method} changed the cue count"
        elif deviation.total <= 0:
            reason = f"{method} produced no cues to compare"
        elif deviation.fraction > self._max_moved_fraction:
            reason = (
                f"{method} moved {deviation.moved}/{deviation.total} cues "
                "independently"
            )
        else:
            self._log.debug(
                "%s moved %d/%d cue(s) from the median shift (%+.3fs); ok",
                method,
                deviation.moved,
                deviation.total,
                deviation.median_shift,
            )
            return synced
        notes.append(reason)
        self._log.warning(
            "%s rejected for this candidate: %s (median shift %+.3fs, "
            "tolerance %ss); trying the next method",
            method,
            reason,
            deviation.median_shift,
            _seconds(self._move_tolerance),
        )
        return None

    def _working_directory(self):
        """A temp dir under STATE_DIR (falls back to the system temp dir)."""
        if self._work_dir is None:
            return tempfile.TemporaryDirectory(prefix="cinema-sync-")
        try:
            self._work_dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            self._log.warning(
                "cannot use %s for sync scratch space (%s); using the system temp dir",
                self._work_dir,
                exc,
            )
            return tempfile.TemporaryDirectory(prefix="cinema-sync-")
        return tempfile.TemporaryDirectory(dir=str(self._work_dir))


def _detail(headline: str, notes: list[str]) -> str:
    """The verdict sentence plus whatever the guard threw away (L38)."""
    return "; ".join([headline, *notes])


def _seconds(value: float) -> str:
    """`1.0` → `"1s"`, `0.5` → `"0.5s"` (log friendly)."""
    return f"{value:g}s"


__all__ = [
    "METHOD_ALASS",
    "METHOD_ASIS",
    "METHOD_FFSUBSYNC",
    "SYNC_METHODS",
    "SyncValidator",
    "Verdict",
]
