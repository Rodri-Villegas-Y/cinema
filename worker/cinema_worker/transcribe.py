"""faster-whisper transcription (T14, design L43).

The `generate` stage's engine: transcribe a film's audio into SRT cues, which
the stage then translates. faster-whisper runs on CTranslate2, so the device is
`cpu` or `cuda` exactly like the translation engine, and the model is chosen by
capability: `large-v3` (int8_float16) when CUDA is available, `small` (int8) on
CPU — both overridable.

VAD is enabled (`vad_filter=True`, Silero V6): without it Whisper invents text
over silence and music. Audio is decoded by PyAV (bundled with faster-whisper),
so no separate ffmpeg step is needed here.

The model is downloaded on first use into `STATE_DIR/models` (a volume), never
baked into the image: the choice depends on the machine and `large-v3` is ~1.5
GB int8. A `pause_check` callback is polled between segments so the GPU can be
yielded to Jellyfin's transcoder mid-transcription (raises
`TranscriptionYielded`); a `deadline` bounds one job.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence

#: faster-whisper model names (Systran/faster-whisper-* on the Hub).
MODELS = ("tiny", "base", "small", "medium", "large-v3")
#: The model the CPU tier uses by default (fast enough, ~460 MB int8).
CPU_MODEL = "small"
#: The model the GPU tier uses by default (best for Korean, ~1.5 GB int8).
CUDA_MODEL = "large-v3"
#: CUDA runs int8 weights with float16 compute; CPU runs plain int8.
CUDA_COMPUTE_TYPE = "int8_float16"
CPU_COMPUTE_TYPE = "int8"
#: CTranslate2 beam size; 5 is the usual quality/latency compromise.
DEFAULT_BEAM_SIZE = 5
#: Whisper auto-detects the language when none is given.
AUTO_LANGUAGE = "auto"
#: A transcription whose language could not be detected.
UNDETERMINED = "und"
#: Whisper's auto-detect reads one 30 s window by default, which is often
#: silence or music; look at several spread over the film instead.
LANGUAGE_DETECTION_SEGMENTS = 4
#: Below this confidence an auto-detected language is not trusted: an English
#: clip detected as German produced confident gibberish (L49).
MIN_LANGUAGE_PROBABILITY = 0.6
#: TMDB language codes that Whisper names differently.
_TMDB_TO_WHISPER = {"cn": "yue"}


def whisper_language(code: object) -> str | None:
    """A TMDB `original_language` as a Whisper language code, or `None`.

    `None` means "let Whisper detect it": no code, `xx` (TMDB's "no linguistic
    content") and `auto` all fall back to detection.
    """
    if not isinstance(code, str):
        return None
    value = code.strip().lower()
    if not value or value in ("xx", AUTO_LANGUAGE):
        return None
    return _TMDB_TO_WHISPER.get(value, value)


class TranscriptionError(Exception):
    """Base class for every failure of the transcription engine."""


class TranscriptionUnavailable(TranscriptionError):
    """faster-whisper (or a model) is not available in this environment."""


class TranscriptionFailed(TranscriptionError):
    """The model ran but produced no usable transcription."""


class LanguageNotTrusted(TranscriptionFailed):
    """The auto-detected language is not plausible enough to deliver (L49).

    Carries the detected language and its probability so the `generate` stage
    can say `language detection not trusted: de 52%` in the item's log.
    """

    def __init__(
        self,
        message: str,
        *,
        language: str | None = None,
        probability: float | None = None,
    ) -> None:
        super().__init__(message)
        self.language = language
        self.probability = probability


class TranscriptionYielded(TranscriptionError):
    """`pause_check` fired: the GPU was yielded to an active transcode."""


@dataclass(frozen=True)
class Capability:
    """The device and model the transcriber resolves for this machine."""

    device: str
    model: str
    compute_type: str


@dataclass(frozen=True)
class Segment:
    """One transcribed cue: a time range and its text."""

    start: float
    end: float
    text: str


@dataclass(frozen=True)
class Transcription:
    """The whole transcription of one video."""

    language: str
    segments: tuple[Segment, ...]
    duration: float = 0.0


def cuda_available() -> bool:
    """True when CTranslate2 can see a CUDA device (injectable in tests)."""
    try:
        import ctranslate2  # type: ignore[import-not-found]
    except Exception:
        return False
    try:
        return int(ctranslate2.get_cuda_device_count()) > 0
    except Exception:
        return False


def resolve_capability(
    device: str,
    model: str,
    *,
    probe: Callable[[], bool] = cuda_available,
) -> Capability:
    """Map `auto` settings to a concrete device/model (pure and testable).

    - device `auto` → `cuda` when the probe finds a GPU, else `cpu`;
    - model `auto` → `large-v3` on CUDA (the ≥ 6 GB-VRAM assumption), `small`
      on CPU;
    - an unknown explicit model falls back to that same per-device default.
    """
    resolved_device = (device or "").strip().lower()
    if resolved_device == "auto":
        resolved_device = "cuda" if bool(probe()) else "cpu"

    resolved_model = (model or "").strip().lower()
    if resolved_model == "auto" or resolved_model not in MODELS:
        resolved_model = CUDA_MODEL if resolved_device == "cuda" else CPU_MODEL

    compute_type = (
        CUDA_COMPUTE_TYPE if resolved_device == "cuda" else CPU_COMPUTE_TYPE
    )
    return Capability(
        device=resolved_device,
        model=resolved_model,
        compute_type=compute_type,
    )


def format_timestamp(seconds: float) -> str:
    """`123.456` → `00:02:03,456` (SRT timing, always non-negative)."""
    ms = max(0, int(round(float(seconds) * 1000)))
    hours, ms = divmod(ms, 3_600_000)
    minutes, ms = divmod(ms, 60_000)
    secs, ms = divmod(ms, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{ms:03d}"


def segments_to_srt(segments: Iterable[Segment]) -> str:
    """Render transcribed segments as an SRT document (cues, timings, text)."""
    blocks: list[str] = []
    index = 0
    for segment in segments:
        text = (segment.text or "").strip()
        if not text:
            continue
        index += 1
        blocks.append(
            f"{index}\n"
            f"{format_timestamp(segment.start)} --> {format_timestamp(segment.end)}\n"
            f"{text}\n"
        )
    if not blocks:
        return ""
    return "\n".join(blocks) + "\n"


def _whisper_model(name: str, **kwargs: Any) -> Any:
    """Default factory: `faster_whisper.WhisperModel`, imported on first use."""
    try:
        import faster_whisper  # type: ignore[import-not-found]
    except ImportError as exc:
        raise TranscriptionUnavailable(
            "the generation stage needs faster-whisper; run it in the worker "
            "image or switch TRANSCRIPTION=off"
        ) from exc
    return faster_whisper.WhisperModel(name, **kwargs)


class Transcriber:
    """faster-whisper wrapper: lazy model load, VAD on, SRT segments out."""

    engine = "faster-whisper"

    def __init__(
        self,
        *,
        model: str,
        device: str,
        compute_type: str,
        models_dir: str,
        beam_size: int = DEFAULT_BEAM_SIZE,
        language: str = AUTO_LANGUAGE,
        model_factory: Callable[..., Any] | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self.model_name = model
        self.device = device
        self.compute_type = compute_type
        self.models_dir = str(models_dir)
        self.beam_size = max(1, int(beam_size))
        self.language = (language or "").strip().lower() or AUTO_LANGUAGE
        self._model_factory = model_factory or _whisper_model
        self._log = logger or logging.getLogger("cinema_worker.transcribe")
        self._model: Any = None

    def _load(self) -> Any:
        if self._model is not None:
            return self._model
        self._log.info(
            "loading whisper model %s on %s (%s)",
            self.model_name,
            self.device,
            self.compute_type,
        )
        try:
            self._model = self._model_factory(
                self.model_name,
                device=self.device,
                compute_type=self.compute_type,
                download_root=self.models_dir,
            )
        except TranscriptionUnavailable:
            raise
        except Exception as exc:
            raise TranscriptionUnavailable(
                f"cannot load the whisper model {self.model_name}: "
                f"{type(exc).__name__}: {exc}"
            ) from exc
        return self._model

    def transcribe(
        self,
        video: str | Path,
        *,
        language: str | None = None,
        pause_check: Callable[[], bool] | None = None,
        deadline: float | None = None,
        clock: Callable[[], float] | None = None,
    ) -> Transcription:
        """Transcribe `video` into segments, or raise a typed failure.

        `language` is a concrete ISO 639-1 code, or `None`/`auto` to let Whisper
        detect it. `pause_check` (polled between segments) and `deadline` (an
        absolute `clock()` value) let the caller yield the GPU or bound the job.
        """
        video_path = Path(video)
        if not video_path.is_file():
            raise TranscriptionFailed(f"video {video_path.name} does not exist")

        model = self._load()
        wanted_language = whisper_language(language or self.language)

        def run(code: str | None) -> tuple[Any, Any]:
            return model.transcribe(
                str(video_path),
                language=code,
                beam_size=self.beam_size,
                vad_filter=True,
                language_detection_segments=LANGUAGE_DETECTION_SEGMENTS,
            )

        try:
            try:
                segments_iter, info = run(wanted_language)
            except ValueError:
                # A language Whisper does not know: detect it instead.
                if wanted_language is None:
                    raise
                wanted_language = None
                segments_iter, info = run(None)
        except TranscriptionError:
            raise
        except Exception as exc:
            raise TranscriptionFailed(
                f"transcription failed for {video_path.name}: "
                f"{type(exc).__name__}: {exc}"
            ) from exc

        collected: list[Segment] = []
        try:
            for segment in segments_iter:
                if clock is not None and deadline is not None and clock() > deadline:
                    raise TranscriptionFailed(
                        f"transcription of {video_path.name} exceeded the time budget"
                    )
                if pause_check is not None and pause_check():
                    raise TranscriptionYielded(
                        "GPU yielded to an active transcode"
                    )
                text = (segment.text or "").strip()
                if text:
                    collected.append(
                        Segment(
                            float(segment.start), float(segment.end), text
                        )
                    )
        except TranscriptionError:
            raise
        except Exception as exc:
            # The segment iterator is lazy: a decoder/CUDA failure surfaces
            # here, not at the `transcribe` call, and must stay non-fatal.
            raise TranscriptionFailed(
                f"transcription failed for {video_path.name}: "
                f"{type(exc).__name__}: {exc}"
            ) from exc

        probability = getattr(info, "language_probability", None)
        if (
            wanted_language is None
            and isinstance(probability, (int, float))
            and probability < MIN_LANGUAGE_PROBABILITY
        ):
            raise LanguageNotTrusted(
                f"the language of {video_path.name} was detected as "
                f"{_info_language(info)!r} with only {probability:.0%} "
                "confidence; not trusting it",
                language=_info_language(info),
                probability=float(probability),
            )

        if not collected:
            raise TranscriptionFailed(
                f"no speech transcribed for {video_path.name}"
            )
        return Transcription(
            language=_info_language(info),
            segments=tuple(collected),
            duration=_info_duration(info),
        )

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return (
            f"Transcriber(model={self.model_name!r}, device={self.device!r}, "
            f"compute_type={self.compute_type!r})"
        )


def _info_language(info: Any) -> str:
    value = getattr(info, "language", None)
    if not isinstance(value, str) or not value.strip():
        return UNDETERMINED
    return value.strip().lower()


def _info_duration(info: Any) -> float:
    value = getattr(info, "duration", 0.0)
    return float(value) if isinstance(value, (int, float)) else 0.0


__all__ = [
    "AUTO_LANGUAGE",
    "CUDA_COMPUTE_TYPE",
    "CPU_COMPUTE_TYPE",
    "CUDA_MODEL",
    "CPU_MODEL",
    "Capability",
    "DEFAULT_BEAM_SIZE",
    "LanguageNotTrusted",
    "MODELS",
    "Segment",
    "Transcriber",
    "Transcription",
    "TranscriptionError",
    "TranscriptionFailed",
    "TranscriptionUnavailable",
    "TranscriptionYielded",
    "UNDETERMINED",
    "cuda_available",
    "format_timestamp",
    "resolve_capability",
    "whisper_language",
    "LANGUAGE_DETECTION_SEGMENTS",
    "MIN_LANGUAGE_PROBABILITY",
    "segments_to_srt",
]
