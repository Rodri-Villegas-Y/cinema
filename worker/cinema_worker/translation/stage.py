"""The `translate` pipeline stage: one more language from a track we have (L40).

Runs after `sidecar` and `opensubtitles`. By the time the pipeline gets here
every wanted language that an earlier stage could find is already delivered
(the runner stops as soon as all of them are covered), so this stage looks at
what those stages left **next to the video** and translates it into the wanted
languages that are still missing:

    <basename>.en.srt  →  <basename>.es.srt      (source: "translated")

Source preference: English first (every OPUS-MT set is built around it and it
is the language OpenSubtitles falls back to), then any other track the engine
has a pair (or a pivot) for. A track with no language (`<basename>.srt` =
`und`) is never a source: we cannot claim to translate "unknown".

The source track stays where it is: the pipeline keeps every track the earlier
stages produced, so the job ends with the English original *and* the
translation. The output is written atomically (temp + rename, mode `644`) in
the same directory as the video, because that is what the backend serves.

Failures never escape: an unavailable engine, a failed batch or the job
deadline ends the stage with the source-language track and a `detail` for the
backend log, never a lost subtitle.
"""

from __future__ import annotations

import logging
import os
import time
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence

from ..config import parse_languages
from ..pipeline import UNDETERMINED_LANGUAGE, StageOutcome, Track, report_progress
from ..sidecar import discover_subtitle_tracks
from ..state import atomic_write_text
from ..subtitle_text import decode_subtitle
from .base import (
    TranslationFailed,
    TranslationTimeout,
    TranslationUnavailable,
    UnsupportedPair,
    supports,
)
from .cues import parse_srt, translate_srt

#: Every track this stage produces is attributed to this source (contract L22).
TRACK_SOURCE = "translated"
#: The source language we prefer (OpenSubtitles' fallback, OPUS-MT's hub).
PREFERRED_SOURCE = "en"
#: Default budget for one job; `TRANSLATION_MAX_SECONDS` overrides it.
DEFAULT_MAX_SECONDS = 900.0
#: `reporter(item_id, state, detail)` — the backend progress call (L22).
ProgressReporter = Callable[..., Any]


class TranslationStage:
    """Pipeline stage that translates a track into the missing languages."""

    name = "translate"
    state = "translating"

    def __init__(
        self,
        translator: object,
        *,
        library_dir: str | os.PathLike[str],
        languages: str | Iterable[str] | None = None,
        max_seconds: float = DEFAULT_MAX_SECONDS,
        batch_size: int | None = None,
        reporter: ProgressReporter | None = None,
        clock: Callable[[], float] = time.monotonic,
        logger: logging.Logger | None = None,
    ) -> None:
        self.translator = translator
        self.library_dir = Path(library_dir)
        self.languages = parse_languages(languages)
        self.max_seconds = float(max_seconds) if float(max_seconds) > 0 else 0.0
        self.batch_size = batch_size
        self.reporter = reporter
        self._clock = clock
        self._log = logger or logging.getLogger("cinema_worker.translation.stage")

    # -- pipeline entry point ---------------------------------------------
    def run(
        self, job: Mapping[str, Any], wanted: Sequence[str] | None = None
    ) -> StageOutcome:
        if not isinstance(job, Mapping):
            return StageOutcome()
        video = self._video_path(job)
        if video is None:
            return StageOutcome()

        wanted_languages = parse_languages(list(wanted or ())) or self.languages
        if not wanted_languages:
            self._log.info(
                "no subtitle language configured; not translating item_id=%s",
                job.get("itemId"),
            )
            return StageOutcome()

        available = self._available_tracks(video)
        if not available:
            self._log.info(
                "translate stage: no track to translate for item_id=%s",
                job.get("itemId"),
            )
            return StageOutcome()

        missing = [code for code in wanted_languages if code not in available]
        if not missing:
            self._log.info(
                "translate stage: every wanted language is already there for "
                "item_id=%s; nothing to do",
                job.get("itemId"),
            )
            return StageOutcome()

        targets: list[tuple[str, str, Path]] = []
        for language in missing:
            source = self._choose_source(available, language)
            if source is None:
                continue
            targets.append((language, source[0], source[1]))

        if not targets:
            self._log.info(
                "translate stage: no source language the engine supports for "
                "item_id=%s (available=%s, missing=%s, engine=%s)",
                job.get("itemId"),
                ",".join(sorted(available)) or "none",
                ",".join(missing),
                getattr(self.translator, "engine", "?"),
            )
            return StageOutcome()

        self._report_translating(job)
        deadline = (self._clock() + self.max_seconds) if self.max_seconds else None

        tracks: list[Track] = []
        for language, source_language, source_path in targets:
            try:
                track = self._translate_one(
                    job, video, language, source_language, source_path, deadline
                )
            except TranslationTimeout as exc:
                self._log.warning(
                    "translation timed out for item_id=%s: %s", job.get("itemId"), exc
                )
                return StageOutcome(
                    tracks=tuple(tracks),
                    detail=f"translation timeout: {exc}",
                )
            except TranslationUnavailable as exc:
                self._log.warning(
                    "translation engine unavailable for item_id=%s: %s",
                    job.get("itemId"),
                    exc,
                )
                return StageOutcome(
                    tracks=tuple(tracks),
                    detail=f"translation engine unavailable: {exc}",
                )
            except TranslationFailed as exc:
                self._log.warning(
                    "translation failed for item_id=%s: %s", job.get("itemId"), exc
                )
                return StageOutcome(
                    tracks=tuple(tracks), detail=f"translation failed: {exc}"
                )
            except UnsupportedPair as exc:
                self._log.info(
                    "translate stage: %s -> %s is not supported by the engine (%s)",
                    source_language,
                    language,
                    exc,
                )
                continue
            except Exception as exc:  # a stage bug must never lose the tracks
                self._log.warning(
                    "translation failed unexpectedly for item_id=%s (%s): %s",
                    job.get("itemId"),
                    type(exc).__name__,
                    exc,
                )
                return StageOutcome(
                    tracks=tuple(tracks),
                    detail=f"translation failed: {type(exc).__name__}: {exc}",
                )
            if track is not None:
                tracks.append(track)

        return StageOutcome(tracks=tuple(tracks))

    # -- one language ------------------------------------------------------
    def _translate_one(
        self,
        job: Mapping[str, Any],
        video: Path,
        language: str,
        source_language: str,
        source_path: Path,
        deadline: float | None,
    ) -> Track | None:
        """Translate one track and write it next to the video."""
        try:
            text = decode_subtitle(source_path.read_bytes())
        except OSError as exc:
            self._log.warning("cannot read %s: %s", source_path.name, exc)
            return None

        self._report(
            job, f"translating {source_language} → {language} ({_cues(_count_cues(text))})"
        )
        translated, stats = translate_srt(
            text,
            source_language,
            language,
            self.translator,
            batch_size=self.batch_size,
            deadline=deadline,
            clock=self._clock,
            logger=self._log,
        )
        if stats.cues <= 0 or not translated.strip():
            self._log.info(
                "translate stage: %s has no cues to translate", source_path.name
            )
            return None
        if stats.units <= 0 or stats.translated <= 0:
            # The engine answered nothing usable for any sentence: delivering a
            # copy of the source under a translated label would be a lie.
            raise TranslationFailed(
                f"the engine translated none of the {stats.units} sentence(s)"
            )

        target = video.with_name(f"{video.stem}.{language}.srt")
        atomic_write_text(target, translated)
        self._log.info(
            "translated %s to %s: cues=%d units=%d kept_source=%d seconds=%.1f "
            "engine=%s model=%s",
            source_language,
            language,
            stats.cues,
            stats.units,
            stats.kept_source,
            stats.seconds,
            stats.engine,
            stats.model or "?",
        )
        self._report(
            job,
            f"translated: {_cues(stats.cues)} in {float(stats.seconds):.1f} s",
        )
        return Track(
            language=language,
            path=str(target),
            source=TRACK_SOURCE,
            auto_generated=True,
        )

    # -- helpers -----------------------------------------------------------
    def _available_tracks(self, video: Path) -> dict[str, Path]:
        """The subtitle files next to the video, by language (inside the library)."""
        try:
            found = discover_subtitle_tracks(video, library_dir=self.library_dir)
        except Exception as exc:  # pragma: no cover - discovery is defensive
            self._log.warning("cannot look for subtitles next to %s: %s", video.name, exc)
            return {}
        return {track.language: Path(track.path) for track in found}

    def _choose_source(
        self, available: Mapping[str, Path], target: str
    ) -> tuple[str, Path] | None:
        """The best source track for `target`: English first, then the rest."""
        candidates = [
            code
            for code in available
            if code != UNDETERMINED_LANGUAGE and code != target
        ]
        ordered = sorted(
            candidates, key=lambda code: (code != PREFERRED_SOURCE, code)
        )
        for code in ordered:
            if supports(self.translator, code, target):
                return code, available[code]
        return None

    def _report_translating(self, job: Mapping[str, Any]) -> None:
        """Report `translating` once per job (contract L22); never fatal."""
        report_progress(
            self.reporter, job.get("itemId"), self.state, None, logger=self._log
        )

    def _report(self, job: Mapping[str, Any], detail: str) -> None:
        """One `translating` line with a short human detail (T17b); never fatal."""
        report_progress(
            self.reporter, job.get("itemId"), self.state, detail, logger=self._log
        )

    def _video_path(self, job: Mapping[str, Any]) -> Path | None:
        raw = job.get("filePath")
        if not isinstance(raw, str) or not raw.strip():
            self._log.debug("job has no filePath; skipping item_id=%s", job.get("itemId"))
            return None
        video = Path(raw)
        try:
            resolved = Path(os.path.realpath(video))
            root = Path(os.path.realpath(self.library_dir))
            resolved.relative_to(root)
        except (OSError, ValueError):
            self._log.warning(
                "video %r is outside the library root; not translating it", raw
            )
            return None
        return video

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"TranslationStage(library_dir={str(self.library_dir)!r})"


__all__ = [
    "DEFAULT_MAX_SECONDS",
    "PREFERRED_SOURCE",
    "TRACK_SOURCE",
    "TranslationStage",
]


def _count_cues(text: str) -> int:
    """The timed cues of a subtitle document (the rule `translate_srt` counts)."""
    try:
        return sum(1 for cue in parse_srt(text) if cue.timing is not None)
    except Exception:  # pragma: no cover - defensive: parsing is already proven
        return 0


def _cues(count: int) -> str:
    """`748 cues` / `1 cue`, for the activity log lines."""
    return f"{count} cue" if count == 1 else f"{count} cues"
