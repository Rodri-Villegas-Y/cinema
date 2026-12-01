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

T12 (design L36) plugs the sync/validation in as a *verdict provider*:

- a `moviehash_match` candidate is trusted: it only has to look like an SRT,
  the film's audio is never decoded for it;
- every other candidate is scored against the film's speech; a good one is
  delivered as-is, a bad one is run through `alass` and then `ffsubsync`, and
  the first variant that passes is delivered (the *synced* text, not the raw
  download, which stays in the cache);
- a job stops after `SUBTITLE_MAX_CANDIDATES` downloads;
- a broken VAD toolchain (missing ffmpeg/webrtcvad, decode timeout) does not
  reject anything: one warning, then the plain T11 validation for that job, so
  a missing tool never leaves a user without subtitles.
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
from .pipeline import StageOutcome, Track, report_progress
from .ranking import rank_candidates, result_attributes, result_file_id
from .state import atomic_write_text
from .subtitle_text import decode_subtitle, validate_subtitle_file
from .vad import VadError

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
#: The search steps `_queries` yields, most specific first.
SEARCH_HASH = "hash"
SEARCH_IMDB = "imdb"
SEARCH_TMDB = "tmdb"
Validator = Callable[[Path], bool]
#: `verdict(video, downloaded_subtitle)` → what to do with that candidate.
VerdictProvider = Callable[[Path, Path], Any]
#: `reporter(item_id, state, detail)` — the backend progress call (L22).
ProgressReporter = Callable[..., Any]


class _RunState:
    """Per-job bookkeeping: the download budget, the sync fallback and what
    has already been reported to the backend (T17b)."""

    def __init__(self, max_candidates: int | None) -> None:
        self.max_candidates = max_candidates
        self.downloads = 0
        self.candidates = 0
        #: How many ranked candidates the searches returned for this job.
        self.found = 0
        self.exhausted = False
        self.sync_broken = False
        self.syncing_reported = False
        self.search_reported = False
        self.best_score: float | None = None
        self.best_method: str | None = None

    def can_download(self) -> bool:
        """False once the job has spent its allowance (or is out)."""
        if self.max_candidates is not None and self.downloads >= self.max_candidates:
            self.exhausted = True
            return False
        return True

    def note_verdict(self, verdict: Any) -> None:
        score = getattr(verdict, "score_after", None)
        if not isinstance(score, (int, float)):
            return
        if self.best_score is None or float(score) > self.best_score:
            self.best_score = float(score)
            self.best_method = getattr(verdict, "method", None)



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
        verdict_provider: VerdictProvider | None = None,
        max_candidates: int | None = None,
        reporter: ProgressReporter | None = None,
        clock: Callable[[], float] = time.time,
        logger: logging.Logger | None = None,
    ) -> None:
        self.client = client
        self.library_dir = Path(library_dir)
        self.languages = parse_languages(languages)
        self.validator = validator or validate_subtitle_file
        #: `None` means "plain T11": no analysis, no sync, no candidate budget.
        self.verdict_provider = verdict_provider
        self.max_candidates = max_candidates
        self.reporter = reporter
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
            retry_after, detail, quota_reset = self._quota_retry(reset_at)
            self._report_quota(job, quota_reset)
            return StageOutcome(retry_after_seconds=retry_after, detail=detail)

        tracks: list[Track] = []
        retry_after: int | None = None
        detail: str | None = None
        run = _RunState(self.max_candidates)

        for language in wanted_languages:
            try:
                track = self._deliver(video, job, language, run)
            except _QuotaReached as signal:
                retry_after, detail, quota_reset = self._quota_retry(signal.reset_at)
                self._report_quota(job, quota_reset)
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
                    video, job, FALLBACK_LANGUAGE, run, fallback=True
                )
            except _QuotaReached as signal:
                retry_after, detail, quota_reset = self._quota_retry(signal.reset_at)
                self._report_quota(job, quota_reset)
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
            rejected = self._best_detail(run)
            if rejected is not None:
                detail = rejected
                self._log.info(
                    "opensubtitles rejected every candidate for item_id=%s (%s)",
                    job.get("itemId"),
                    rejected,
                )
            else:
                self._log.info(
                    "opensubtitles found nothing usable for item_id=%s", job.get("itemId")
                )
        if not tracks and retry_after is None and run.found == 0:
            self._report(job, "no candidates")
        return StageOutcome(
            tracks=tuple(tracks), retry_after_seconds=retry_after, detail=detail
        )

    def _best_detail(self, run: _RunState) -> str | None:
        """`best score 0.41 (alass) over 3 candidates`, or `None` without sync."""
        if run.best_score is None or self.verdict_provider is None:
            return None
        return (
            f"best score {run.best_score:.2f} ({run.best_method or 'as-is'})"
            f" over {run.candidates} candidate"
            f"{'s' if run.candidates != 1 else ''}"
        )

    # -- one language ------------------------------------------------------
    def _deliver(
        self,
        video: Path,
        job: Mapping[str, Any],
        language: str,
        run: _RunState,
        *,
        fallback: bool = False,
    ) -> Track | None:
        candidates = self._candidates(video, job, language, run)
        total = len(candidates)
        for position, candidate in enumerate(candidates, start=1):
            if run.exhausted or not run.can_download():
                break
            file_id = result_file_id(candidate)
            if file_id is None:
                continue
            track = self._try_candidate(
                video,
                job,
                candidate,
                file_id,
                language,
                run,
                fallback=fallback,
                position=(position, total),
            )
            if track is not None:
                return track
        return None

    def _candidates(
        self, video: Path, job: Mapping[str, Any], language: str, run: _RunState
    ) -> list[Mapping[str, Any]]:
        results: list[Mapping[str, Any]] = []
        seen: set[int] = set()
        steps: list[str] = []
        hash_match = False
        for kind, params in self._queries(video, job, language):
            steps.append(kind)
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
                if _hash_match(candidate):
                    hash_match = True
                if file_id is None or file_id in seen:
                    continue
                seen.add(file_id)
                results.append(candidate)
        self._report_search(job, run, hash_match=hash_match, steps=steps)
        ranked = rank_candidates(results, video.name, language)
        run.found += len(ranked)
        return ranked

    def _queries(
        self, video: Path, job: Mapping[str, Any], language: str
    ) -> Iterable[tuple[str, dict[str, str]]]:
        """The search steps for one language, most specific first."""
        digest = movie_hash(video)
        if digest:
            yield SEARCH_HASH, {"moviehash": digest, "languages": language}

        imdb = imdb_number(job.get("imdbId"))
        if imdb:
            yield SEARCH_IMDB, {"imdb_id": imdb, "languages": language}

        tmdb = job.get("tmdbId")
        if isinstance(tmdb, int) and not isinstance(tmdb, bool) and tmdb > 0:
            yield SEARCH_TMDB, {"tmdb_id": str(tmdb), "languages": language}

    # -- one candidate -----------------------------------------------------
    def _try_candidate(
        self,
        video: Path,
        job: Mapping[str, Any],
        candidate: Mapping[str, Any],
        file_id: int,
        language: str,
        run: _RunState,
        *,
        fallback: bool = False,
        position: tuple[int, int] | None = None,
    ) -> Track | None:
        cached = self.client.state.cached(file_id)
        if cached is None:
            if not run.can_download():
                return None
            data = self._download(file_id, run)
            if not data:
                self._log.info(
                    "opensubtitles candidate %s is empty; trying the next one", file_id
                )
                self._report_candidate(job, position, "rejected (empty download)")
                return None
            cached = self.client.state.store_cache(file_id, data)

        hash_match = _hash_match(candidate)
        text = self._accepted_text(video, job, cached, hash_match, run, position)
        if text is None:
            return None

        target = video.with_name(f"{video.stem}.{language}.srt")
        atomic_write_text(target, text)
        self._log.info(
            "opensubtitles delivered language=%s from file_id=%s", language, file_id
        )
        return Track(
            language=language,
            path=str(target),
            source=TRACK_SOURCE,
            fallback=fallback,
        )

    # -- validation / sync (T12) -------------------------------------------
    def _accepted_text(
        self,
        video: Path,
        job: Mapping[str, Any],
        cached: Path,
        hash_match: bool,
        run: _RunState,
        position: tuple[int, int] | None = None,
    ) -> str | None:
        """The text to deliver for one cached download, or `None` to reject it."""
        if self.verdict_provider is None:
            return self._t11_text(cached, job, position)

        try:
            looks_like_srt = bool(self.validator(cached))
        except Exception as exc:  # a broken validator must not lose the job
            self._log.warning(
                "validator raised for %s (%s); rejecting it",
                cached.name,
                type(exc).__name__,
            )
            looks_like_srt = False
        if not looks_like_srt:
            self._log.info(
                "opensubtitles candidate %s is not a subtitle; trying the next one",
                cached.name,
            )
            self._report_candidate(job, position, "rejected (not a subtitle)")
            return None

        # L37: a hash match is NOT trusted any more. Measured live, analysing
        # a candidate costs ~0.3 s once the film's speech map is cached (the
        # first decode of a 2 h film took ~15 s), and an uploader can attach a
        # badly timed file to the right hash. The hash still ranks the
        # candidate first (ranking.py); it just has to pass the same check.
        if run.sync_broken:
            return self._t11_text(cached, job, position)

        self._report_syncing(job, run)
        try:
            verdict = self.verdict_provider(video, cached)
        except VadError as exc:
            # A broken toolchain is not the candidate's fault (L36).
            run.sync_broken = True
            self._log.warning(
                "sync validation unavailable (%s: %s); falling back to the plain "
                "subtitle check for this job so subtitles are still delivered",
                type(exc).__name__,
                exc,
            )
            return self._t11_text(cached, job, position)

        run.candidates += 1
        run.note_verdict(verdict)
        self._log.info(
            "opensubtitles candidate file_id=%s hash_match=%s score_before=%s "
            "method=%s score_after=%s verdict=%s detail=%r",
            cached.stem,
            "yes" if hash_match else "no",
            _score(verdict, "score_before"),
            getattr(verdict, "method", "?" ),
            _score(verdict, "score_after"),
            "accepted" if getattr(verdict, "accepted", False) else "rejected",
            str(getattr(verdict, "detail", "") or ""),
        )
        self._report_candidate(job, position, _verdict_detail(verdict))
        if not getattr(verdict, "accepted", False):
            return None
        text = getattr(verdict, "text", None)
        if isinstance(text, str) and text.strip():
            return text
        return self._t11_validated_text(cached)

    def _t11_text(
        self, cached: Path, job: Mapping[str, Any], position: tuple[int, int] | None
    ) -> str | None:
        """`_t11_validated_text`, reporting a rejection (T17b)."""
        text = self._t11_validated_text(cached)
        if text is None:
            self._report_candidate(job, position, "rejected (not a subtitle)")
        return text

    def _t11_validated_text(self, cached: Path) -> str | None:
        """T11 behaviour: the file passed, deliver it decoded."""
        try:
            valid = bool(self.validator(cached))
        except Exception:  # pragma: no cover - already validated above
            valid = False
        if not valid:
            return None
        return decode_subtitle(cached.read_bytes())

    def _report_syncing(self, job: Mapping[str, Any], run: _RunState) -> None:
        """Report `syncing` once per job (contract L22); never fatal."""
        if run.syncing_reported:
            return
        run.syncing_reported = True
        report_progress(
            self.reporter, job.get("itemId"), "syncing", None, logger=self._log
        )

    # -- activity log (T17b) ------------------------------------------------
    def _report(self, job: Mapping[str, Any], detail: str) -> None:
        """One `searching` line with a short human detail; never fatal."""
        report_progress(
            self.reporter, job.get("itemId"), self.state, detail, logger=self._log
        )

    def _report_candidate(
        self,
        job: Mapping[str, Any],
        position: tuple[int, int] | None,
        verdict: str,
    ) -> None:
        """`candidate 1/3: …` for the candidate just decided on."""
        if position is None:
            return
        self._report(job, f"candidate {position[0]}/{position[1]}: {verdict}")

    def _report_search(
        self,
        job: Mapping[str, Any],
        run: _RunState,
        *,
        hash_match: bool,
        steps: Sequence[str],
    ) -> None:
        """How the search itself went, once per job: `hash match found` when the
        API matched the film's own hash, else `searching by imdb id` when the
        hash missed and the imdb id is the next step."""
        if run.search_reported:
            return
        if hash_match:
            self._report(job, "hash match found")
        elif SEARCH_IMDB in steps:
            self._report(job, "searching by imdb id")
        else:
            return
        run.search_reported = True

    def _report_quota(self, job: Mapping[str, Any], reset_at: float) -> None:
        """`quota exhausted, retry at HH:MM UTC` (the reset moment, not a path)."""
        self._report(job, f"quota exhausted, retry at {_utc_hhmm(reset_at)} UTC")

    def _download(self, file_id: int, run: _RunState) -> bytes | None:
        self._guard_quota()
        run.downloads += 1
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

    def _quota_retry(self, reset_at: float | None) -> tuple[int, str, float]:
        """The retry delay, the result detail and the reset moment used."""
        now = self._clock()
        if reset_at is None:
            reset_at = now + DEFAULT_QUOTA_WAIT_SECONDS
        seconds = int(reset_at - now) + QUOTA_MARGIN_SECONDS
        return _clamp_retry(seconds), "opensubtitles quota exhausted", float(reset_at)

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


def _hash_match(candidate: Mapping[str, Any]) -> bool:
    """True when the API matched this subtitle to the film's own hash."""
    try:
        attributes = result_attributes(candidate)
    except Exception:  # pragma: no cover - defensive
        return False
    return isinstance(attributes, Mapping) and attributes.get("moviehash_match") is True


def _score(verdict: Any, name: str) -> str:
    """Format one verdict score for the per-candidate log line."""
    value = getattr(verdict, name, None)
    return f"{float(value):.3f}" if isinstance(value, (int, float)) else "?"


def _verdict_detail(verdict: Any) -> str:
    """`score 0.45, synced with alass, accepted` for one analysed candidate."""
    score = getattr(verdict, "score_after", None)
    printed = f"{float(score):.2f}" if isinstance(score, (int, float)) else "?"
    method = str(getattr(verdict, "method", None) or "as-is")
    accepted = "accepted" if getattr(verdict, "accepted", False) else "rejected"
    if method == "as-is":
        # No sync tool ran: an accepted file was already in sync, a rejected
        # one simply failed the check.
        how = "already in sync, " if accepted == "accepted" else ""
        return f"score {printed}, {how}{accepted}"
    return f"score {printed}, synced with {method}, {accepted}"


def _utc_hhmm(timestamp: float) -> str:
    """`1700000120.0` → `22:15` (UTC, no date: the activity log shows the day)."""
    return time.strftime("%H:%M", time.gmtime(float(timestamp)))


__all__ = [
    "CREDENTIALS_RETRY_SECONDS",
    "FALLBACK_LANGUAGE",
    "MIN_RETRY_SECONDS",
    "OpensubtitlesStage",
    "QUOTA_MARGIN_SECONDS",
    "TRANSIENT_RETRY_SECONDS",
    "imdb_number",
]