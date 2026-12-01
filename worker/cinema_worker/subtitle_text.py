"""Subtitle text: decode ladder, newline normalisation and validation (L24 r3).

Whatever the network hands over is untrusted bytes: an `.srt` from a Windows
tool, a Latin-1 file from an old rip, or an HTML error page served instead of
a subtitle. This module turns bytes into clean UTF-8 text or says "not a
subtitle", and nothing else.
"""

from __future__ import annotations

from pathlib import Path

#: The backend stores and serves subtitles; 2 MB is far beyond any real file.
MAX_SUBTITLE_BYTES = 2 * 1024 * 1024
#: Order matters: strict UTF-8 first, then Windows-1252, then the byte map.
DECODE_LADDER = ("utf-8-sig", "cp1252", "latin-1")
#: Markers that mean "an HTML page, not a subtitle". `<i>`/`<b>` are valid cues.
_HTML_MARKERS = (
    "<!doctype",
    "<html",
    "<head",
    "<body",
    "<script",
    "<div",
    "<meta",
)
_BOM = "\ufeff"


class SubtitleTextError(ValueError):
    """The bytes cannot be read as subtitle text at all."""


def decode_subtitle(data: bytes) -> str:
    """Decode subtitle bytes through the ladder (UTF-8 → cp1252 → Latin-1).

    Latin-1 maps every byte, so the ladder only fails for a non-bytes input.
    A BOM is dropped and line endings are normalised to LF.
    """
    if not isinstance(data, (bytes, bytearray)):
        raise SubtitleTextError("subtitle data must be bytes")
    for encoding in DECODE_LADDER:
        try:
            return normalize_newlines(bytes(data).decode(encoding))
        except UnicodeDecodeError:
            continue
    # Unreachable: Latin-1 never raises, but keep the contract explicit.
    raise SubtitleTextError("subtitle bytes cannot be decoded")


def normalize_newlines(text: str) -> str:
    """Drop a leading BOM and turn CRLF/CR into LF (WebVTT wants LF)."""
    if text.startswith(_BOM):
        text = text[len(_BOM) :]
    return text.replace("\r\n", "\n").replace("\r", "\n")


def looks_like_html(text: str) -> bool:
    """True when the payload is an HTML document rather than a subtitle."""
    head = normalize_newlines(text).lstrip().lower()
    return head.startswith(_HTML_MARKERS) or any(
        marker in head[:2048] for marker in _HTML_MARKERS[1:]
    )


def _has_a_cue(text: str) -> bool:
    """At least one timing line with a non-empty text line under it."""
    for block in text.split("\n\n"):
        lines = [line for line in block.split("\n") if line.strip()]
        for index, line in enumerate(lines):
            if "-->" in line and any(
                candidate.strip() for candidate in lines[index + 1 :]
            ):
                return True
    return False


def looks_like_subtitle(text: str) -> bool:
    """True when `text` carries at least one real cue."""
    if not isinstance(text, str):
        return False
    normalized = normalize_newlines(text)
    if len(normalized.encode("utf-8")) > MAX_SUBTITLE_BYTES:
        return False
    if looks_like_html(normalized):
        return False
    return _has_a_cue(normalized)


def validate_subtitle(data: bytes | str) -> bool:
    """The default candidate check: is this a usable subtitle file?"""
    if isinstance(data, str):
        return looks_like_subtitle(data)
    if not isinstance(data, (bytes, bytearray)):
        return False
    if not data or len(data) > MAX_SUBTITLE_BYTES:
        return False
    try:
        text = decode_subtitle(data)
    except SubtitleTextError:
        return False
    return looks_like_subtitle(text)


def validate_subtitle_file(path: str | Path) -> bool:
    """`validate_subtitle` over a file, refusing oversized files unread."""
    try:
        size = Path(path).stat().st_size
    except OSError:
        return False
    if size <= 0 or size > MAX_SUBTITLE_BYTES:
        return False
    try:
        data = Path(path).read_bytes()
    except OSError:
        return False
    return validate_subtitle(data)


__all__ = [
    "DECODE_LADDER",
    "MAX_SUBTITLE_BYTES",
    "SubtitleTextError",
    "decode_subtitle",
    "looks_like_html",
    "looks_like_subtitle",
    "normalize_newlines",
    "validate_subtitle",
    "validate_subtitle_file",
]
