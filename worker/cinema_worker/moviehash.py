"""The OpenSubtitles movie hash (contract L24 rule 1).

A 64-bit value derived from the file alone, so OpenSubtitles can match a
subtitle to *this* release even when the file name says nothing useful:

    size + sum(first 8 bytes, next 8 bytes, … of the first 64 KiB)
         + sum(last 64 KiB, little-endian uint64 words)   mod 2**64

Files smaller than 128 KiB have no hash (`None`), which also means the search
falls back to the ids, exactly as the API expects.
"""

from __future__ import annotations

import struct
from pathlib import Path

#: The slice of the file that is summed: 64 KiB at each end.
HASH_CHUNK = 64 * 1024
#: Below this size (two chunks, no overlap) the hash is not defined.
MOVIEHASH_MIN_BYTES = 2 * HASH_CHUNK
#: One chunk is 8192 little-endian unsigned 64-bit words.
_WORD_COUNT = HASH_CHUNK // 8
_WORD_FORMAT = struct.Struct(f"<{_WORD_COUNT}Q")
_UINT64_MODULUS = 1 << 64


def movie_hash(path: str | Path) -> str | None:
    """The 16-hex-digit OpenSubtitles hash of `path`, or `None`.

    `None` means "cannot be hashed": the file is missing, unreadable, shorter
    than 128 KiB, or shorter than expected while being read (a growing file).
    """
    try:
        size = Path(path).stat().st_size
    except OSError:
        return None
    if size < MOVIEHASH_MIN_BYTES:
        return None

    total = size
    try:
        with Path(path).open("rb") as handle:
            for offset in (0, size - HASH_CHUNK):
                chunk = _read_exactly(handle, offset)
                if chunk is None:
                    return None
                total += sum(_WORD_FORMAT.unpack(chunk))
    except (OSError, struct.error):
        return None

    return f"{total % _UINT64_MODULUS:016x}"


def _read_exactly(handle, offset: int) -> bytes | None:
    """Read one full chunk starting at `offset`, or `None` when it is short."""
    handle.seek(offset)
    chunk = handle.read(HASH_CHUNK)
    return chunk if len(chunk) == HASH_CHUNK else None


__all__ = ["HASH_CHUNK", "MOVIEHASH_MIN_BYTES", "movie_hash"]
