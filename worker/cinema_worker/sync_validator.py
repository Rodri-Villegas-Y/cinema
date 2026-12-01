"""The candidate verdict: keep it, sync it, or reject it (T12, design L36).

One candidate is downloaded (one unit of the daily OpenSubtitles allowance), so
the decision has to be cheap, deterministic and explainable:

1. analyse the raw download against the film's speech
   (`scoring.analyse` over the `vad` timeline): well synced? → accept as-is;
2. otherwise `alass` (it also fixes framerate drift and splits a film into
   segments), analyse its output; good? → accept **its** text;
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
    DEFAULT_MIN_SCORE,
    accept,
    analyse,
    parse_srt_cues,
)
from .state import SUBTITLE_FILE_MODE, atomic_write_text
from .subtitle_text import decode_subtitle
from .syncers import (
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

        for method in SYNC_METHODS:
            synced = self._sync(method, video_path, subtitle, raw_text)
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
                    detail=f"{method} sync (score {score_before:.2f} → {score:.2f})",
                    metrics=synced_metrics,
                    score_before=score_before,
                    method=method,
                    score_after=score,
                )

        return Verdict(
            accepted=False,
            text=None,
            detail=f"best score {best_score:.2f} ({best_method})",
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
        self, method: str, video: Path, subtitle: Path, raw_text: str
    ) -> str | None:
        """Run one tool in a throwaway dir; `None` when it cannot help."""
        with self._working_directory() as directory:
            work = Path(directory)
            srt_in = work / "input.srt"
            srt_out = work / f"{method}.srt"
            atomic_write_text(srt_in, raw_text, mode=SUBTITLE_FILE_MODE)
            run = run_alass if method == METHOD_ALASS else run_ffsubsync
            try:
                return run(
                    video,
                    srt_in,
                    srt_out,
                    runner=self._runner,
                    timeout=self._timeout,
                )
            except SyncUnavailable:
                self._log.debug("%s is not installed; skipping it", method)
                return None
            except SyncError as exc:
                self._log.warning(
                    "%s could not sync %s: %s", method, subtitle.name, exc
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


__all__ = [
    "METHOD_ALASS",
    "METHOD_ASIS",
    "METHOD_FFSUBSYNC",
    "SYNC_METHODS",
    "SyncValidator",
    "Verdict",
]
