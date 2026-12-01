"""Fakes for the T12 sync/validation tests: timelines, SRTs, tools.

Nothing here talks to the network or spawns a real process, so the sync and
stage tests exercise the real code paths (validator → alass → ffsubsync →
metric → accept rule) while the toolchain stays replaceable:

- `timeline_from_bursts` builds the speech timeline the VAD would produce;
- `srt_from_cues` / `cues_from_timeline` build matching subtitles;
- `FakePopen` stands in for `subprocess.Popen` (ffmpeg's PCM stream);
- `FakeRunner` stands in for `subprocess.run` (alass / ffsubsync).
"""

from __future__ import annotations

from pathlib import Path

#: One VAD frame, matching `cinema_worker.vad.DEFAULT_FRAME_MS`.
FRAME_MS = 30


def timeline_from_bursts(
    bursts,
    frames: int,
    *,
    frame_ms: int = FRAME_MS,
) -> bytearray:
    """A speech timeline (`frames` frames) with speech inside every burst."""
    timeline = bytearray(frames)
    for start_s, end_s in bursts:
        first = max(0, int(round(start_s * 1000 / frame_ms)))
        last = min(frames, int(round(end_s * 1000 / frame_ms)))
        for index in range(first, last):
            timeline[index] = 1
    return timeline


def cues_from_timeline(
    timeline,
    *,
    frame_ms: int = FRAME_MS,
    min_frames: int = 1,
):
    """One cue per run of speech frames (a subtitle that fits the film)."""
    cues = []
    start = None
    for index, flag in enumerate(list(timeline) + [0]):
        if flag and start is None:
            start = index
        elif not flag and start is not None:
            if index - start >= min_frames:
                cues.append((start * frame_ms / 1000, index * frame_ms / 1000))
            start = None
    return cues


def format_timestamp(seconds: float) -> str:
    """`1.5` → `00:00:01,500` (SRT form, comma millis)."""
    total_ms = max(0, int(round(seconds * 1000)))
    hours, rest = divmod(total_ms, 3_600_000)
    minutes, rest = divmod(rest, 60_000)
    secs, millis = divmod(rest, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def srt_from_cues(cues) -> str:
    """A valid SRT document for `cues`, like a real subtitle file."""
    blocks = []
    for index, (start, end) in enumerate(cues, start=1):
        blocks.append(
            f"{index}\n{format_timestamp(start)} --> {format_timestamp(end)}\n"
            f"Line {index}\n"
        )
    return "\n".join(blocks) + ("\n" if blocks else "")


def shifted(cues, seconds: float):
    """Cues moved by `seconds` (negative values clamp at 0)."""
    return [
        (max(0.0, start + seconds), max(0.0, end + seconds)) for start, end in cues
    ]


class FakeStream:
    """A file-like stand-in for `Popen.stdout` / `Popen.stderr`."""

    def __init__(self, data: bytes = b"", *, chunk_size: int | None = None):
        self._data = bytes(data)
        self._position = 0
        self.chunk_size = chunk_size
        self.read_sizes: list[int] = []

    def read(self, size: int | None = -1) -> bytes:
        requested = -1 if size is None else int(size)
        self.read_sizes.append(requested)
        limit = len(self._data) - self._position
        if requested is not None and requested > 0:
            limit = min(limit, requested)
        if limit <= 0:
            return b""
        chunk = self._data[self._position : self._position + limit]
        self._position += limit
        return chunk


class FakePopen:
    """`subprocess.Popen` look-alike; the factory is `popen_for(...)`."""

    def __init__(
        self,
        stdout: bytes = b"",
        *,
        stderr: bytes = b"",
        returncode: int = 0,
        wait_error: BaseException | None = None,
        argv=None,
    ):
        self.argv = argv
        self.stdout = FakeStream(stdout)
        self.stderr = FakeStream(stderr)
        self.returncode = returncode
        self.wait_error = wait_error
        self.killed = False
        self.waits: list[float | None] = []

    def wait(self, timeout: float | None = None) -> int:
        self.waits.append(timeout)
        if self.wait_error is not None:
            raise self.wait_error
        return self.returncode

    def kill(self) -> None:
        self.killed = True

    def poll(self):
        return None if self.killed else self.returncode


class FakePopenFactory:
    """Callable `popen` replacement that records the argv it was given.

    `process` may also be a callable returning a fresh `FakePopen`, so one
    factory can serve several decodes of the same file.
    """

    def __init__(self, process):
        self.process = process
        self.calls: list[list[str]] = []

    def __call__(self, argv, **kwargs):
        self.calls.append(list(argv))
        if isinstance(self.process, BaseException):
            raise self.process
        if callable(self.process):
            return self.process()
        return self.process


class CompletedProcess:
    """`subprocess.run` result look-alike."""

    def __init__(self, returncode: int = 0, stdout: str = "", stderr: str = ""):
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


class FakeRunner:
    """Callable `runner` replacement for `syncers` (records every call)."""

    def __init__(self, handler=None):
        self.handler = handler
        self.calls: list[tuple[list[str], dict]] = []

    def __call__(self, argv, **kwargs):
        argv = [str(part) for part in argv]
        self.calls.append((argv, kwargs))
        if self.handler is None:
            return CompletedProcess()
        outcome = self.handler(argv, kwargs)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome if outcome is not None else CompletedProcess()

    @property
    def commands(self) -> list[str]:
        return [Path(argv[0]).name for argv, _kwargs in self.calls]


def writes(text: str, *, returncode: int = 0, stderr: str = ""):
    """A runner handler that writes `text` to the output path and succeeds."""

    def handler(argv, _kwargs):
        Path(argv[-1]).write_text(text, encoding="utf-8", newline="\n")
        return CompletedProcess(returncode=returncode, stderr=stderr)

    return handler


def writes_bytes(data: bytes, *, returncode: int = 0):
    def handler(argv, _kwargs):
        Path(argv[-1]).write_bytes(data)
        return CompletedProcess(returncode=returncode)

    return handler


def fails(message: str = "boom", *, returncode: int = 1):
    def handler(_argv, _kwargs):
        return CompletedProcess(returncode=returncode, stderr=message)

    return handler


class RecordingSpeech:
    """A `speech(video)` provider that returns a fixed timeline and counts."""

    def __init__(self, timeline, *, error: BaseException | None = None):
        self.timeline = timeline
        self.error = error
        self.calls: list[Path] = []

    def __call__(self, video):
        self.calls.append(Path(video))
        if self.error is not None:
            raise self.error
        return self.timeline


__all__ = [
    "CompletedProcess",
    "cues_from_timeline",
    "FakePopen",
    "FakePopenFactory",
    "FakeRunner",
    "FakeStream",
    "fails",
    "format_timestamp",
    "FRAME_MS",
    "RecordingSpeech",
    "shifted",
    "srt_from_cues",
    "timeline_from_bursts",
    "writes",
    "writes_bytes",
]
