"""The `opensubtitles` stage: hash-first search, one download at a time (L24).

Order of work for one language, from cheapest to most expensive:

1. `moviehash` (the file itself) → the subtitle was made for this exact rip;
2. `imdb_id` (numeric, no `tt`, no leading zeros);
3. `tmdb_id`.

All candidates of the three searches are deduplicated by `file_id` and ranked
(`ranking.rank_candidates`), then walked **one at a time**: a candidate is
downloaded only when the previous one failed validation, so a daily quota of
20 downloads is never spent on a guess. Downloads are cached by `file_id`, so
re-running a job never pays for the same file twice.

Quota (`remaining`/`reset_at`) lives in `STATE_DIR/opensubtitles.json`. When
it is exhausted the stage does not touch the API at all and asks the pipeline
for a retry at the reset moment; a transient failure asks for one in 15
minutes; rejected credentials ask for one in an hour.

Whatever passes validation is written as `<video basename>.<lang>.srt` next to
the video (atomic, mode 644), because that is what the backend serves and what
T12 will sync. When no wanted language is found, English is tried last and
kept as a track — T13 translates it later.
"""

from __future__ import annotations

import logging
import os
import time
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence

from .config import parse_languages
from .moviehash import movie_hash
from .opensubtitles import (
    AuthenticationFailed,
    OpensubtitlesClient,
    OpensubtitlesError,
    QuotaExceeded,
    Transient,
)
from .pipeline import StageOutcome, Track
from .ranking import rank_candidates, result_file_id
from .state import atomic_write_text
from .subtitle_text import decode_subtitle, validate_subtitle_file

#: A quota reset is padded so a request never lands a second too early.
QUOTA_MARGIN_SECONDS = 300
#: A network hiccup is retried 15 minutes later (L24 rule 7).
TRANSIENT_RETRY_SECONDS = 15 * 60
#: Rejected credentials are not retried for an hour (L24 rule 1).
CREDENTIALS_RETRY_SECONDS = 60 * 60
#: The backend refuses a retry shorter than a minute or longer than two days.
MIN_RETRY_SECONDS = 60
MAX_RETRY_SECONDS = 172_800
#: When the API does not say when the quota resets, assume it is tomorrow.
DEFAULT_QUOTA_WAIT_SECONDS = 60 * 60
#: The language tried when no wanted language could be found (L24 rule 6).
FALLBACK_LANGUAGE = "en"
#: Every track this stage produces is attributed to this source.
TRACK_SOURCE = "opensubtitles"

Validator = Callable[[Path], bool]


class _QuotaReached(Exception):
    """Internal signal: the daily allowance is gone (carries the reset time)."""

    def __init__(self, reset_at: float | None):
        super().__init__("quota reached")
        self.reset_at = reset_at


class _TransientFailure(Exception):
    """Internal signal: the API is unreachable right now."""


class _CredentialsRejected(Exception):
    """Internal signal: the configured credentials were rejected."""


def imdb_number(value: Any) -> str | None:
    """`tt0083658` → `83658`: the API wants the number without `tt` or zeros.

    Only the contract's string form is accepted; an all-zero or non-numeric id
    is not searchable and returns `None`.
    """
    if not isinstance(value, str):
        return None
    digits = value.strip()
    if digits[:2].lower() == "tt":
        digits = digits[2:]
    digits = digits.lstrip("0")
    return digits if digits.isdigit() else None


class OpensubtitlesStage:
    """Pipeline stage that searches and downloads OpenSubtitles subtitles."""

    name = "opensubtitles"
    state = "searching"

    def __init__(
        self,
        client: OpensubtitlesClient,
        *,
        library_dir: str | os.PathLike[str],
        languages: str | Iterable[str] | None = None,
        validator: Validator | None = None,
        clock: Callable[[], float] = time.time,
        logger: logging.Logger | None = None,
    ) -> None:
        self.client = client
        self.library_dir = Path(library_dir)
        self.languages = parse_languages(languages)
        self.validator = validator or validate_subtitle_file
        self._clock = clock
        self._log = logger or logging.getLogger("cinema_worker.opensubtitles")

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
            self._log.info("no subtitle language configured; skipping item_id=%s", job.get("itemId"))
            return StageOutcome()

        # Rule 5: with the daily allowance spent there is nothing to search for,
        # so not even a search request is made before the reset.
        remaining, reset_at = self.client.quota()
        if (
            remaining is not None
            and remaining <= 0
            and reset_at is not None
            and self._clock() < reset_at
        ):
            retry_after, detail = self._quota_retry(reset_at)
            return StageOutcome(retry_after_seconds=retry_after, detail=detail)

        tracks: list[Track] = []
        retry_after: int | None = None
        detail: str | None = None

        for language in wanted_languages:
            try:
                track = self._deliver(video, job, language)
            except _QuotaReached as signal:
                retry_after, detail = self._quota_retry(signal.reset_at)
                break
            except _TransientFailure:
                retry_after = TRANSIENT_RETRY_SECONDS
                detail = "opensubtitles is temporarily unavailable"
                break
            except _CredentialsRejected:
                retry_after = CREDENTIALS_RETRY_SECONDS
                detail = "opensubtitles rejected the configured credentials"
                break
            if track is not None:
                tracks.append(track)

        if (
            not tracks
            and retry_after is None
            and FALLBACK_LANGUAGE not in wanted_languages
        ):
            try:
                fallback = self._deliver(
                    video, job, FALLBACK_LANGUAGE, fallback=True
                )
            except _QuotaReached as signal:
                retry_after, detail = self._quota_retry(signal.reset_at)
            except _TransientFailure:
                retry_after = TRANSIENT_RETRY_SECONDS
                detail = "opensubtitles is temporarily unavailable"
            except _CredentialsRejected:
                retry_after = CREDENTIALS_RETRY_SECONDS
                detail = "opensubtitles rejected the configured credentials"
            else:
                if fallback is not None:
                    tracks.append(fallback)

        if not tracks and retry_after is None and detail is None:
            self._log.info(
                "opensubtitles found nothing usable for item_id=%s", job.get("itemId")
            )
        return StageOutcome(
            tracks=tuple(tracks), retry_after_seconds=retry_after, detail=detail
        )

    # -- one language ------------------------------------------------------
    def _deliver(
        self,
        video: Path,
        job: Mapping[str, Any],
        language: str,
        *,
        fallback: bool = False,
    ) -> Track | None:
        for candidate in self._candidates(video, job, language):
            file_id = result_file_id(candidate)
            if file_id is None:
                continue
            track = self._try_candidate(video, file_id, language, fallback=fallback)
            if track is not None:
                return track
        return None

    def _candidates(
        self, video: Path, job: Mapping[str, Any], language: str
    ) -> list[Mapping[str, Any]]:
        results: list[Mapping[str, Any]] = []
        seen: set[int] = set()
        for params in self._queries(video, job, language):
            try:
                found = self.client.search(params)
            except Transient as exc:
                raise _TransientFailure(str(exc)) from exc
            except AuthenticationFailed as exc:
                raise _CredentialsRejected(str(exc)) from exc
            except QuotaExceeded as exc:
                # Search does not spend quota, but a 406 here still means
                # "come back after the reset" rather than a job failure.
                reset_at = exc.reset_at
                if reset_at is None:
                    reset_at = self.client.quota()[1]
                raise _QuotaReached(reset_at) from exc
            except OpensubtitlesError as exc:
                # One failing search step must not lose the others.
                self._log.warning(
                    "opensubtitles search failed (%s); continuing",
                    type(exc).__name__,
                )
                continue
            for candidate in found:
                file_id = result_file_id(candidate)
                if file_id is None or file_id in seen:
                    continue
                seen.add(file_id)
                results.append(candidate)
        return rank_candidates(results, video.name, language)

    def _queries(
        self, video: Path, job: Mapping[str, Any], language: str
    ) -> Iterable[dict[str, str]]:
        """The search steps for one language, most specific first."""
        digest = movie_hash(video)
        if digest:
            yield {"moviehash": digest, "languages": language}

        imdb = imdb_number(job.get("imdbId"))
        if imdb:
            yield {"imdb_id": imdb, "languages": language}

        tmdb = job.get("tmdbId")
        if isinstance(tmdb, int) and not isinstance(tmdb, bool) and tmdb > 0:
            yield {"tmdb_id": str(tmdb), "languages": language}

    # -- one candidate -----------------------------------------------------
    def _try_candidate(
        self, video: Path, file_id: int, language: str, *, fallback: bool = False
    ) -> Track | None:
        cached = self.client.state.cached(file_id)
        if cached is None:
            data = self._download(file_id)
            if not data:
                self._log.info(
                    "opensubtitles candidate %s is empty; trying the next one", file_id
                )
                return None
            cached = self.client.state.store_cache(file_id, data)

        try:
            valid = bool(self.validator(cached))
        except Exception as exc:  # a broken validator must not lose the job
            self._log.warning(
                "validator raised for candidate %s (%s); rejecting it",
                file_id,
                type(exc).__name__,
            )
            valid = False
        if not valid:
            self._log.info(
                "opensubtitles candidate %s failed validation; trying the next one",
                file_id,
            )
            return None

        target = video.with_name(f"{video.stem}.{language}.srt")
        atomic_write_text(target, decode_subtitle(cached.read_bytes()))
        self._log.info(
            "opensubtitles delivered language=%s from file_id=%s", language, file_id
        )
        return Track(
            language=language,
            path=str(target),
            source=TRACK_SOURCE,
            fallback=fallback,
        )

    def _download(self, file_id: int) -> bytes | None:
        self._guard_quota()
        try:
            link = self.client.download(file_id)
            return self.client.fetch_subtitle(link.link)
        except QuotaExceeded as exc:
            reset_at = exc.reset_at
            if reset_at is None:
                reset_at = self.client.quota()[1]
            raise _QuotaReached(reset_at) from exc
        except Transient as exc:
            raise _TransientFailure(str(exc)) from exc
        except AuthenticationFailed as exc:
            raise _CredentialsRejected(str(exc)) from exc

    def _guard_quota(self) -> None:
        """Never call `/download` when the state says there is nothing left."""
        remaining, reset_at = self.client.quota()
        if remaining is None or remaining > 0:
            return
        if reset_at is not None and self._clock() < reset_at:
            raise _QuotaReached(reset_at)

    def _quota_retry(self, reset_at: float | None) -> tuple[int, str]:
        now = self._clock()
        if reset_at is None:
            reset_at = now + DEFAULT_QUOTA_WAIT_SECONDS
        seconds = int(reset_at - now) + QUOTA_MARGIN_SECONDS
        return _clamp_retry(seconds), "opensubtitles quota exhausted"

    # -- helpers -----------------------------------------------------------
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
                "video %r is outside the library root; not writing a subtitle there",
                raw,
            )
            return None
        return video

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"OpensubtitlesStage(library_dir={str(self.library_dir)!r})"


def _clamp_retry(seconds: int) -> int:
    return max(MIN_RETRY_SECONDS, min(int(seconds), MAX_RETRY_SECONDS))


__all__ = [
    "CREDENTIALS_RETRY_SECONDS",
    "FALLBACK_LANGUAGE",
    "MIN_RETRY_SECONDS",
    "OpensubtitlesStage",
    "QUOTA_MARGIN_SECONDS",
    "TRANSIENT_RETRY_SECONDS",
    "imdb_number",
]
