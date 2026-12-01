"""Ranking of OpenSubtitles search results (contract L24 rule 2).

Pure functions, no HTTP and no filesystem, so the order the worker will try is
testable without a network:

1. the requested language (the API filters per language, so this only
   demotes a candidate that slipped in), then a `moviehash` match (the file
   itself vouched for the subtitle),
2. `ai_translated`/`machine_translated` dropped unless nothing else is left,
3. `from_trusted` releases preferred,
4. `hearing_impaired` demoted (not dropped: sometimes it is all there is),
5. release name similarity to the video's file name (resolution, source,
   codec and group tokens weigh more than ordinary words),
6. `download_count`,
7. the API's own order, so equal candidates stay stable.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Mapping, Sequence

#: Alphanumeric runs; release names use `.`/`-`/`_` as separators.
_TOKEN = re.compile(r"[a-z0-9]+")
#: Tokens that describe the release itself, not the movie: they decide whether
#: a subtitle was made for *this* rip.
_TECHNICAL_TOKENS = frozenset(
    {
        "480p",
        "576p",
        "720p",
        "1080p",
        "2160p",
        "4k",
        "uhd",
        "web",
        "webdl",
        "webrip",
        "bluray",
        "bdrip",
        "brrip",
        "dvdrip",
        "hdtv",
        "hdrip",
        "remux",
        "x264",
        "x265",
        "h264",
        "h265",
        "hevc",
        "avc",
        "xvid",
        "10bit",
        "8bit",
        "aac",
        "ac3",
        "dts",
        "ddp",
        "atmos",
    }
)
#: A technical token is worth more than an ordinary shared word.
_TECHNICAL_WEIGHT = 4


def result_attributes(result: Mapping[str, Any]) -> Mapping[str, Any]:
    """The `attributes` object of a search result (or the result itself)."""
    attributes = result.get("attributes") if isinstance(result, Mapping) else None
    return attributes if isinstance(attributes, Mapping) else result  # type: ignore[return-value]


def result_file_id(result: Mapping[str, Any]) -> int | None:
    """The `file_id` `/download` needs, or `None` for an unusable entry."""
    files = result_attributes(result).get("files")
    if not isinstance(files, Sequence) or isinstance(files, (str, bytes)):
        return None
    for entry in files:
        if not isinstance(entry, Mapping):
            continue
        value = entry.get("file_id")
        if isinstance(value, bool):
            continue
        if isinstance(value, int) and value > 0:
            return value
        if isinstance(value, str) and value.strip().isdigit():
            return int(value.strip())
    return None


def result_release_name(result: Mapping[str, Any]) -> str:
    """The release name of a result, falling back to its file name."""
    attributes = result_attributes(result)
    release = attributes.get("release")
    if isinstance(release, str) and release.strip():
        return release.strip()
    files = attributes.get("files")
    if isinstance(files, Sequence) and not isinstance(files, (str, bytes)):
        for entry in files:
            if isinstance(entry, Mapping):
                name = entry.get("file_name")
                if isinstance(name, str) and name.strip():
                    return name.strip()
    return ""


def _tokens(text: str) -> set[str]:
    return {token for token in _TOKEN.findall(text.lower()) if len(token) > 1}


def name_similarity(release_name: str, video_filename: str) -> int:
    """How many meaningful tokens the release name and the video share.

    The extension of the video file is ignored (`Blade Runner (1982).mp4` →
    `blade runner 1982`) and technical tokens count for more, so a release
    made for the same rip beats one that only shares the title.
    """
    release_tokens = _tokens(release_name)
    video_tokens = _tokens(Path(video_filename).stem)
    shared = release_tokens & video_tokens
    technical = len(shared & _TECHNICAL_TOKENS)
    return (len(shared) - technical) + technical * _TECHNICAL_WEIGHT


def _flag(attributes: Mapping[str, Any], name: str) -> bool:
    return attributes.get(name) is True


def _is_translated(attributes: Mapping[str, Any]) -> bool:
    return _flag(attributes, "ai_translated") or _flag(attributes, "machine_translated")


def _download_count(attributes: Mapping[str, Any]) -> int:
    value = attributes.get("download_count")
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return 0


def _language(attributes: Mapping[str, Any]) -> str:
    value = attributes.get("language")
    return value.strip().lower() if isinstance(value, str) else ""


def rank_candidates(
    results: Sequence[Mapping[str, Any]],
    video_filename: str,
    wanted_lang: str | None = None,
) -> list[Mapping[str, Any]]:
    """Order candidates best-first; never mutates or filters the input list."""
    entries = list(results)
    untranslated = [entry for entry in entries if not _is_translated(result_attributes(entry))]
    # Rule 2: translated subtitles are the last resort, not an alternative.
    pool = untranslated or entries

    wanted = (wanted_lang or "").strip().lower()

    def key(indexed: tuple[int, Mapping[str, Any]]):
        index, entry = indexed
        attributes = result_attributes(entry)
        similarity = name_similarity(result_release_name(entry), video_filename)
        return (
            0 if not wanted or _language(attributes) in (wanted, "") else 1,
            0 if _flag(attributes, "moviehash_match") else 1,
            0 if _flag(attributes, "from_trusted") else 1,
            1 if _flag(attributes, "hearing_impaired") else 0,
            -similarity,
            -_download_count(attributes),
            index,
        )

    ordered = sorted(enumerate(pool), key=key)
    return [entry for _index, entry in ordered]


__all__ = [
    "name_similarity",
    "rank_candidates",
    "result_attributes",
    "result_file_id",
    "result_release_name",
]
