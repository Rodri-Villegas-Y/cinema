"""The `sidecar` stage: subtitles that already sit next to the video.

Files produced by the scene (or dropped there by the user) are the cheapest
and best synced subtitles available, so they are checked before any network
source — no download, no sync, no quota.

Recognised names, next to the video:

    <basename>.es.srt          language `es`
    <basename>.es.vtt          language `es`
    <basename>.srt             language `und`  (unknown)
    <basename>.es.forced.srt   skipped: "forced" subtitles are not a normal
                               track and must not shadow the regular one
"""

from __future__ import annotations

import logging
import os
import re
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence

from .config import parse_languages
from .pipeline import UNDETERMINED_LANGUAGE, Track, report_progress, select_tracks

#: Subtitle containers the backend can convert to WebVTT.
SUBTITLE_EXTENSIONS = (".srt", ".vtt")
#: Extensions from most to least preferred for one language.
_EXTENSION_RANK = {".srt": 0, ".vtt": 1}
#: A language code in a file name: `es`, `en`, `spa`, `pt`…
_LANGUAGE_CODE = re.compile(r"^[a-z]{2,3}$")
#: Marker for hearing-impaired / forced-narrative tracks we ignore.
_FORCED = "forced"
#: `reporter(item_id, state, detail)` — the backend progress call (L22).
ProgressReporter = Callable[..., Any]


def find_sidecar_tracks(
    video_path: str | os.PathLike[str],
    *,
    library_dir: str | os.PathLike[str],
    languages: str | Iterable[str] | None = None,
) -> list[Track]:
    """Return the sidecar subtitles of `video_path`, wanted languages first.

    Only paths inside `library_dir` are returned: the backend refuses to serve
    (and to store) a track outside the library, so nothing else is offered.
    """
    wanted = parse_languages(languages)
    tracks = [
        track
        for track in discover_subtitle_tracks(video_path, library_dir=library_dir)
        if track.language == UNDETERMINED_LANGUAGE
        or not wanted
        or track.language in wanted
    ]
    return select_tracks(tracks, wanted)


def discover_subtitle_tracks(
    video_path: str | os.PathLike[str],
    *,
    library_dir: str | os.PathLike[str],
) -> list[Track]:
    """Every subtitle file next to `video_path`, in any language, sorted.

    The unfiltered core of `find_sidecar_tracks`, also used by the `translate`
    stage (T13): translating needs *all* the languages that are already there,
    not just the ones the job asked for.
    """
    video = Path(video_path)
    root = Path(library_dir)
    if not _is_inside(video, root):
        return []

    basename = video.stem
    prefix = f"{basename}."

    try:
        siblings = sorted(video.parent.iterdir())
    except OSError:
        return []

    best: dict[str, Track] = {}
    for candidate in siblings:
        if candidate == video or not candidate.is_file():
            continue
        suffix = candidate.suffix.lower()
        if suffix not in SUBTITLE_EXTENSIONS:
            continue
        name = candidate.name[: -len(candidate.suffix)]
        if name == basename:
            remainder = ""
        elif name.startswith(prefix):
            remainder = name[len(prefix) :]
        else:
            continue
        language = _language_from_name(remainder)
        if language is None:
            continue
        if not _is_inside(candidate, root):
            continue

        current = best.get(language)
        if current is None or _EXTENSION_RANK[suffix] < _EXTENSION_RANK[
            Path(current.path).suffix.lower()
        ]:
            best[language] = Track(
                language=language, path=str(candidate), source="sidecar"
            )

    return sorted(best.values(), key=lambda track: track.language)


def _language_from_name(remainder: str) -> str | None:
    """`es` → `es`, `` → `und`, `es.forced`/`spanish` → `None` (ignored)."""
    if not remainder:
        return UNDETERMINED_LANGUAGE

    parts = [part.strip().lower() for part in remainder.split(".")]
    # `<basename>.es.forced.srt` is a forced-narrative track, not a normal one,
    # and must never shadow the regular subtitle; any other multi-part tag
    # (`sdh`, `hi`, …) is not a plain `<lang>` marker either.
    if len(parts) != 1 or _FORCED in parts:
        return None
    language = parts[0]
    return language if _LANGUAGE_CODE.match(language) else None


def _is_inside(path: Path, root: Path) -> bool:
    """True when `path` resolves inside `root` (symlinks included)."""
    try:
        Path(os.path.realpath(path)).relative_to(Path(os.path.realpath(root)))
    except ValueError:
        return False
    return True


class SidecarStage:
    """Pipeline stage that looks for subtitle files next to the video."""

    name = "sidecar"
    state = "searching"

    def __init__(
        self,
        library_dir: str | os.PathLike[str],
        languages: str | Iterable[str] | None = None,
        *,
        reporter: ProgressReporter | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self.library_dir = Path(library_dir)
        self.languages = parse_languages(languages)
        self.reporter = reporter
        self._log = logger or logging.getLogger("cinema_worker.sidecar")

    def run(
        self, job: Mapping[str, Any], wanted: Sequence[str] | None = None
    ) -> list[Track]:
        if not isinstance(job, Mapping):
            return []
        file_path = job.get("filePath")
        if not file_path:
            return []
        tracks = find_sidecar_tracks(
            file_path,
            library_dir=self.library_dir,
            languages=list(wanted or ()) or self.languages,
        )
        self._report_found(job, tracks)
        return tracks

    def _report_found(self, job: Mapping[str, Any], tracks: Sequence[Track]) -> None:
        """`found es, en` / `no sidecar subtitles` (T17b); never fatal."""
        if tracks:
            detail = "found " + ", ".join(track.language for track in tracks)
        else:
            detail = "no sidecar subtitles"
        report_progress(
            self.reporter, job.get("itemId"), self.state, detail, logger=self._log
        )

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"SidecarStage(library_dir={str(self.library_dir)!r})"
