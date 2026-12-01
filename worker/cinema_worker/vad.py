"""The film's speech timeline: ffmpeg → 16 kHz mono PCM → webrtcvad (L36).

`ffmpeg` decodes the audio track to raw 16-bit mono PCM at 16 kHz and pipes it
into `webrtcvad`, which marks every 30 ms frame as speech or not. The result is
**one byte per frame** (1 = speech), i.e. 120 000 bytes for a two-hour film.
PCM is read in bounded chunks and never buffered whole: a 2 GB film is ~230 MB
of PCM, which must not sit in memory (and a real film takes minutes to decode,
so progress is incremental by construction).

Why 16 kHz: webrtcvad only accepts 8/16/32/48 kHz, and the sync tools use
16 kHz too (ffsubsync's own default).

The timeline is cached in `STATE_DIR/vad/<key>.bin`, where the key contains the
file size, its `mtime_ns`, the aggressiveness and the frame length. Several
candidates of the same job (and T14 later) therefore decode the film once.

Failure modes are typed (`VadError`): a missing `ffmpeg` or `webrtcvad`
(`VadToolMissing`), a decode that takes too long (`VadTimeout`), a decoder that
exits non-zero (`VadProcessError`). The stage falls back to the T11 validation
on any of them — a broken toolchain must never leave a user without subtitles.
"""

from __future__ import annotations

import logging
import subprocess
import time
from pathlib import Path
from typing import Any, Callable, Iterable, Iterator

from .state import atomic_write_bytes

#: webrtcvad needs 16-bit mono PCM at one of its supported rates.
SAMPLE_RATE = 16000
SAMPLE_BYTES = 2
#: webrtcvad only accepts 10, 20 or 30 ms frames.
VALID_FRAME_MS = (10, 20, 30)
DEFAULT_FRAME_MS = 30
#: 0 = most permissive (more speech), 3 = strictest. 2 is a good default.
DEFAULT_AGGRESSIVENESS = 2
#: A two-hour film decodes in well under this on a laptop CPU.
DEFAULT_TIMEOUT_SECONDS = 1800.0
#: Read size: 50 frames (1.5 s of audio) per `read()`, ~96 kB.
READ_CHUNK_FRAMES = 50
#: `subprocess.PIPE`, spelled once so the injected factory matches.
_PIPE = subprocess.PIPE

FFMPEG_BINARY = "ffmpeg"
#: Sub-directory of STATE_DIR holding the cached timelines.
VAD_SUBDIR = Path("vad")
#: Cache key format version; bump it when the timeline semantics change.
CACHE_VERSION = 1


class VadError(Exception):
    """Base class for every failure of the speech timeline."""


class VadToolMissing(VadError):
    """`ffmpeg` or `webrtcvad` is not installed in this environment."""

    def __init__(self, tool: str):
        super().__init__(f"{tool} is not available")
        self.tool = tool


class VadTimeout(VadError):
    """The decoder did not finish in time (killed)."""


class VadProcessError(VadError):
    """ffmpeg exited non-zero (unreadable or unsupported audio)."""


def frame_size_bytes(
    frame_ms: int = DEFAULT_FRAME_MS,
    *,
    sample_rate: int = SAMPLE_RATE,
    sample_bytes: int = SAMPLE_BYTES,
) -> int:
    """Bytes of one PCM frame; only the lengths webrtcvad accepts are valid."""
    if int(frame_ms) not in VALID_FRAME_MS:
        raise ValueError(
            f"frame_ms must be one of {VALID_FRAME_MS}, got {frame_ms!r}"
        )
    return int(sample_rate) * int(frame_ms) * int(sample_bytes) // 1000


#: The read size used for the decoder pipe (one 1.5 s request).
READ_CHUNK_BYTES = frame_size_bytes(DEFAULT_FRAME_MS) * READ_CHUNK_FRAMES


def iter_pcm_frames(
    chunks: Iterable[bytes], frame_bytes: int
) -> Iterator[bytes]:
    """Cut a stream of arbitrary chunks into fixed-size frames (pure).

    The trailing incomplete frame is dropped: a partial frame cannot be
    classified, and dropping it can only lose the last 30 ms.
    """
    size = int(frame_bytes)
    if size <= 0:
        raise ValueError("frame_bytes must be positive")
    buffer = bytearray()
    for chunk in chunks:
        if not chunk:
            continue
        buffer.extend(chunk)
        while len(buffer) >= size:
            yield bytes(buffer[:size])
            del buffer[:size]


def build_timeline(
    chunks: Iterable[bytes], *, frame_bytes: int, classify: Callable[[bytes], bool]
) -> bytearray:
    """One byte per frame (1 = speech), built incrementally (pure)."""
    timeline = bytearray()
    for frame in iter_pcm_frames(chunks, frame_bytes):
        timeline.append(1 if classify(frame) else 0)
    return timeline


def webrtcvad_available() -> bool:
    """True when the `webrtcvad` extension is importable."""
    try:
        _load_webrtcvad()
    except VadToolMissing:
        return False
    return True


def _load_webrtcvad():
    """Import `webrtcvad` lazily (it is a C extension, not stdlib)."""
    try:
        import webrtcvad  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover - depends on the environment
        raise VadToolMissing("webrtcvad") from exc
    return webrtcvad


def _state_dir(state: Any) -> Path | None:
    """Accept a `StateStore`, a path, or `None` (no cache)."""
    if state is None:
        return None
    candidate = getattr(state, "state_dir", state)
    return Path(candidate)


def vad_cache_path(
    state: Any,
    video_path: str | Path,
    *,
    aggressiveness: int = DEFAULT_AGGRESSIVENESS,
    frame_ms: int = DEFAULT_FRAME_MS,
) -> Path | None:
    """`STATE_DIR/vad/<key>.bin` for this file, or `None` without a state dir."""
    root = _state_dir(state)
    if root is None:
        return None
    try:
        info = Path(video_path).stat()
    except OSError:
        return None
    key = (
        f"v{CACHE_VERSION}-{info.st_size}-{info.st_mtime_ns}"
        f"-{int(aggressiveness)}-{int(frame_ms)}"
    )
    return root / VAD_SUBDIR / f"{key}.bin"


def speech_timeline(
    video_path: str | Path,
    *,
    state: Any = None,
    popen: Callable[..., Any] | None = None,
    detector: Any = None,
    aggressiveness: int = DEFAULT_AGGRESSIVENESS,
    frame_ms: int = DEFAULT_FRAME_MS,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    clock: Callable[[], float] = time.monotonic,
    logger: logging.Logger | None = None,
) -> bytearray:
    """The speech timeline of `video_path` (1 byte per `frame_ms` frame).

    `state` is a `StateStore`, a path, or `None` (no cache); `popen` and
    `detector` are injectable for tests (`subprocess.Popen` and a
    `webrtcvad.Vad` by default).
    """
    log = logger or logging.getLogger("cinema_worker.vad")
    video = Path(video_path)
    if not video.is_file():
        raise VadError(f"video {video} does not exist")

    size = frame_size_bytes(frame_ms)
    cached = vad_cache_path(
        state, video, aggressiveness=aggressiveness, frame_ms=frame_ms
    )
    if cached is not None:
        try:
            data = cached.read_bytes()
        except OSError:
            data = b""
        if data:
            log.debug("speech timeline for %s read from %s", video.name, cached.name)
            return bytearray(data)

    if detector is None:
        library = _load_webrtcvad()
        detector = library.Vad(int(aggressiveness))

    def classify(frame: bytes) -> bool:
        return bool(detector.is_speech(frame, SAMPLE_RATE))

    timeline = _decode(
        video,
        frame_bytes=size,
        classify=classify,
        popen=popen,
        timeout=float(timeout),
        clock=clock,
    )

    if cached is not None:
        try:
            atomic_write_bytes(cached, bytes(timeline))
        except OSError as exc:  # a read-only state dir must not lose the job
            log.warning("cannot cache the speech timeline (%s)", exc)
    log.info(
        "speech timeline for %s: %d frames, %.1f%% speech",
        video.name,
        len(timeline),
        (100.0 * sum(timeline) / len(timeline)) if timeline else 0.0,
    )
    return timeline


def _decode(
    video: Path,
    *,
    frame_bytes: int,
    classify: Callable[[bytes], bool],
    popen: Callable[..., Any] | None,
    timeout: float,
    clock: Callable[[], float],
) -> bytearray:
    """Run ffmpeg and build the timeline from its stdout, with a deadline."""
    argv = [
        FFMPEG_BINARY,
        "-nostdin",
        "-hide_banner",
        "-v",
        "error",
        "-i",
        str(video),
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
        "-f",
        "s16le",
        "-",
    ]
    factory = popen or subprocess.Popen
    started = clock()
    try:
        process = factory(argv, stdout=_PIPE, stderr=_PIPE)
    except FileNotFoundError as exc:
        raise VadToolMissing(FFMPEG_BINARY) from exc
    except OSError as exc:
        raise VadProcessError(f"cannot start {FFMPEG_BINARY}: {exc}") from exc

    deadline = started + timeout
    read_size = max(frame_bytes * READ_CHUNK_FRAMES, frame_bytes)
    buffer = bytearray()
    timeline = bytearray()
    try:
        while True:
            chunk = process.stdout.read(read_size)
            if not chunk:
                break
            buffer.extend(chunk)
            while len(buffer) >= frame_bytes:
                frame = bytes(buffer[:frame_bytes])
                del buffer[:frame_bytes]
                timeline.append(1 if classify(frame) else 0)
            if clock() > deadline:
                _kill(process)
                raise VadTimeout(
                    f"{FFMPEG_BINARY} decoding {video.name} took longer than "
                    f"{timeout:.0f}s"
                )

        remaining = deadline - clock()
        try:
            returncode = process.wait(
                timeout=max(remaining, 1.0) if timeout > 0 else None
            )
        except subprocess.TimeoutExpired as exc:
            _kill(process)
            raise VadTimeout(
                f"{FFMPEG_BINARY} decoding {video.name} took longer than {timeout:.0f}s"
            ) from exc
        errors = _stderr_text(process)
    finally:
        _close(process)

    if returncode != 0:
        raise VadProcessError(
            f"{FFMPEG_BINARY} failed for {video.name} (exit {returncode}): {errors}"
        )
    return timeline


def _kill(process: Any) -> None:
    try:
        process.kill()
    except Exception:  # pragma: no cover - the process may already be gone
        pass


def _close(process: Any) -> None:
    for stream in (getattr(process, "stdout", None), getattr(process, "stderr", None)):
        try:
            stream.close()
        except Exception:  # pragma: no cover - a fake or an already closed pipe
            pass


def _stderr_text(process: Any) -> str:
    try:
        raw = process.stderr.read() or b""
    except Exception:  # pragma: no cover - closed stderr
        return ""
    if isinstance(raw, bytes):
        text = raw.decode("utf-8", errors="replace")
    else:
        text = str(raw)
    return " ".join(text.split())[:300]


__all__ = [
    "build_timeline",
    "DEFAULT_AGGRESSIVENESS",
    "DEFAULT_FRAME_MS",
    "DEFAULT_TIMEOUT_SECONDS",
    "FFMPEG_BINARY",
    "frame_size_bytes",
    "iter_pcm_frames",
    "READ_CHUNK_BYTES",
    "SAMPLE_RATE",
    "speech_timeline",
    "vad_cache_path",
    "VadError",
    "VadProcessError",
    "VadTimeout",
    "VadToolMissing",
    "VALID_FRAME_MS",
    "webrtcvad_available",
]
