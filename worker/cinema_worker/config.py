"""Worker configuration, read from the environment (contract L22).

Every value has a container-friendly default so `docker compose up worker`
works with nothing but `BACKEND_URL` and the token file.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping

from .scoring import DEFAULT_MAX_MOVED_FRACTION
from .syncers import (
    DEFAULT_ALASS_SPLIT_PENALTY,
    MAX_SPLIT_PENALTY,
    MIN_SPLIT_PENALTY,
)
from .translation.local import DEFAULT_MODELS_DIR as DEFAULT_TRANSLATION_MODELS_DIR

DEFAULT_BACKEND_URL = "http://backend:8080"
DEFAULT_TOKEN_FILE = "/data/worker.token"
DEFAULT_LANGUAGES = "es"
DEFAULT_POLL_SECONDS = 10.0
DEFAULT_LIBRARY_DIR = "/library"
#: Worker-owned state: quota/login file + the download cache (compose volume).
DEFAULT_STATE_DIR = "/state"
#: The public OpenSubtitles API; `OPENSUBTITLES_BASE_URL` overrides it (tests).
DEFAULT_OPENSUBTITLES_BASE_URL = "https://api.opensubtitles.com/api/v1"
#: T12 (L36): validate/sync downloaded subtitles against the film's speech.
DEFAULT_SUBTITLE_SYNC = "auto"
SUBTITLE_SYNC_MODES = ("auto", "off")
#: f1 threshold of the speech/cue metric; the parent calibrates it.
DEFAULT_SUBTITLE_MIN_SCORE = 0.30
#: Downloads a single job may spend (the daily allowance is ~20).
DEFAULT_SUBTITLE_MAX_CANDIDATES = 3
#: Upper bound for one alass/ffsubsync run (and one VAD decode).
DEFAULT_SUBTITLE_SYNC_TIMEOUT_SECONDS = 900.0
#: webrtcvad aggressiveness: 0 = most permissive, 3 = strictest.
DEFAULT_VAD_AGGRESSIVENESS = 2
#: alass `--split-penalty` (0–1000): its own default of 7 moved cues (L38).
DEFAULT_SUBTITLE_ALASS_SPLIT_PENALTY = DEFAULT_ALASS_SPLIT_PENALTY
#: Share of cues a sync tool may move independently before it is not trusted.
DEFAULT_SUBTITLE_MAX_MOVED_FRACTION = DEFAULT_MAX_MOVED_FRACTION
#: T13 (L40): pluggable translation. `local` needs no network and no key.
DEFAULT_TRANSLATION_ENGINE = "local"
TRANSLATION_ENGINES = ("local", "ollama", "openai-compatible", "off")
#: 0 = the engine's own default (16 local cues, 40 chat cues).
DEFAULT_TRANSLATION_BATCH_SIZE = 0
#: 0 = CTranslate2 picks the thread count.
DEFAULT_TRANSLATION_THREADS = 0
#: One job stops translating after this many seconds (the stage reports it).
DEFAULT_TRANSLATION_MAX_SECONDS = 900.0
#: Ollama speaks the OpenAI API on this host by default (compose service).
DEFAULT_OLLAMA_BASE_URL = "http://ollama:11434"
#: T14 (L43): faster-whisper generation, the last-resort subtitle source.
DEFAULT_TRANSCRIPTION = "on"
TRANSCRIPTION_MODES = ("on", "off")
#: `auto` = CUDA when CTranslate2 sees a GPU, else CPU.
DEFAULT_TRANSCRIPTION_DEVICE = "auto"
TRANSCRIPTION_DEVICES = ("auto", "cpu", "cuda")
#: `auto` = `large-v3` on CUDA, `small` on CPU (see transcribe.py).
DEFAULT_TRANSCRIPTION_MODEL = "auto"
#: Whisper auto-detects the source language by default.
DEFAULT_TRANSCRIPTION_LANGUAGE = "auto"
#: One transcription job runs for at most this long.
DEFAULT_TRANSCRIPTION_MAX_SECONDS = 7200.0
#: `wait` defers GPU transcription while Jellyfin transcodes; `off` runs anyway.
DEFAULT_TRANSCRIPTION_YIELD = "wait"
TRANSCRIPTION_YIELD_MODES = ("wait", "off")
#: Sub-directory of STATE_DIR where faster-whisper downloads its models.
DEFAULT_TRANSCRIPTION_MODELS_SUBDIR = "models"


def parse_languages(value: str | Iterable[str] | None) -> tuple[str, ...]:
    """Normalise a language list: lower-case, dedupe, keep the given order.

    Accepts the comma-separated env form (`"ES, en"`) as well as the list the
    backend sends in a job (`["es"]`). Empty input means "no preference".
    """
    if value is None:
        items: Iterable[str] = ()
    elif isinstance(value, str):
        items = value.split(",")
    else:
        items = value

    codes: list[str] = []
    for item in items:
        if not isinstance(item, str):
            continue
        code = item.strip().lower()
        if code and code not in codes:
            codes.append(code)
    return tuple(codes)


def _positive_seconds(value: str | None, default: float) -> float:
    """`WORKER_POLL_SECONDS`, tolerating blanks and nonsense."""
    try:
        seconds = float((value or "").strip())
    except (TypeError, ValueError):
        return default
    if not math.isfinite(seconds) or seconds <= 0:
        return default
    return seconds


def _non_negative_seconds(value: str | None, default: float) -> float:
    """A job budget where `0` means "no cap" (e.g. `TRANSCRIPTION_MAX_SECONDS`)."""
    try:
        seconds = float((value or "").strip())
    except (TypeError, ValueError):
        return default
    if not math.isfinite(seconds) or seconds < 0:
        return default
    return seconds


def _choice(value: str | None, allowed: tuple[str, ...], default: str) -> str:
    """A mode from a closed set; anything else means the default."""
    text = (value or "").strip().lower()
    return text if text in allowed else default


def _fraction(value: str | None, default: float) -> float:
    """A 0–1 threshold, clamped; blanks and nonsense mean the default."""
    try:
        number = float((value or "").strip())
    except (TypeError, ValueError):
        return default
    if not math.isfinite(number):
        return default
    return max(0.0, min(number, 1.0))


def _positive_int(value: str | None, default: int) -> int:
    """A count that must be at least 1."""
    try:
        number = int((value or "").strip())
    except (TypeError, ValueError):
        return default
    return number if number > 0 else default


def _bounded_int(value: str | None, default: int, low: int, high: int) -> int:
    """An integer clamped into `[low, high]`; nonsense means the default."""
    try:
        number = int((value or "").strip())
    except (TypeError, ValueError):
        return default
    return max(low, min(number, high))


def _bounded_float(
    value: str | None, default: float, low: float, high: float
) -> float:
    """A float clamped into `[low, high]`; nonsense means the default."""
    try:
        number = float((value or "").strip())
    except (TypeError, ValueError):
        return default
    if not math.isfinite(number):
        return default
    return max(low, min(number, high))


@dataclass(frozen=True)
class Config:
    """Resolved worker settings."""

    backend_url: str = DEFAULT_BACKEND_URL
    #: Empty means "read `worker_token_file`" — the backend generates it.
    worker_token: str | None = None
    worker_token_file: Path = Path(DEFAULT_TOKEN_FILE)
    languages: tuple[str, ...] = (DEFAULT_LANGUAGES,)
    poll_seconds: float = DEFAULT_POLL_SECONDS
    library_dir: Path = Path(DEFAULT_LIBRARY_DIR)
    #: Quota/login file and the download cache live here (`worker-state`).
    state_dir: Path = Path(DEFAULT_STATE_DIR)
    #: OpenSubtitles credentials; all three must be set for the source to run.
    opensubtitles_api_key: str | None = None
    opensubtitles_username: str | None = None
    opensubtitles_password: str | None = None
    opensubtitles_base_url: str = DEFAULT_OPENSUBTITLES_BASE_URL
    #: `auto` validates/syncs downloaded subtitles, `off` is plain T11.
    subtitle_sync: str = DEFAULT_SUBTITLE_SYNC
    #: f1 threshold the validator accepts (calibrated on real films).
    subtitle_min_score: float = DEFAULT_SUBTITLE_MIN_SCORE
    #: Downloads one job may spend before it gives up (quota is ~20/day).
    subtitle_max_candidates: int = DEFAULT_SUBTITLE_MAX_CANDIDATES
    #: Time limit of one alass/ffsubsync run (and of one audio decode).
    subtitle_sync_timeout_seconds: float = DEFAULT_SUBTITLE_SYNC_TIMEOUT_SECONDS
    #: webrtcvad aggressiveness, 0–3.
    vad_aggressiveness: int = DEFAULT_VAD_AGGRESSIVENESS
    #: alass `--split-penalty`, 0–1000 (L38: 30 keeps the cues together).
    alass_split_penalty: float = DEFAULT_SUBTITLE_ALASS_SPLIT_PENALTY
    #: Share of cues a sync tool may move independently, 0–1 (L38 guard).
    subtitle_max_moved_fraction: float = DEFAULT_SUBTITLE_MAX_MOVED_FRACTION
    #: `local` | `ollama` | `openai-compatible` | `off` (T13, L40).
    translation_engine: str = DEFAULT_TRANSLATION_ENGINE
    #: Model name of the chat engines (`TRANSLATION_MODEL`).
    translation_model: str | None = None
    #: Cues per engine call; 0 = the engine's own default.
    translation_batch_size: int = DEFAULT_TRANSLATION_BATCH_SIZE
    #: CTranslate2 threads; 0 = automatic.
    translation_threads: int = DEFAULT_TRANSLATION_THREADS
    #: One job may spend at most this long translating.
    translation_max_seconds: float = DEFAULT_TRANSLATION_MAX_SECONDS
    #: Directory the image puts the converted OPUS-MT models in.
    translation_models_dir: Path = DEFAULT_TRANSLATION_MODELS_DIR
    #: Ollama host (the `/v1` OpenAI-compatible endpoint is derived from it).
    ollama_base_url: str = DEFAULT_OLLAMA_BASE_URL
    #: OpenAI-compatible endpoint and key (the key may be empty locally).
    openai_base_url: str | None = None
    openai_api_key: str | None = None
    #: `on` registers the `generate` stage (T14, L43); `off` removes it.
    transcription: str = DEFAULT_TRANSCRIPTION
    #: `auto` | `cpu` | `cuda` — which device faster-whisper uses.
    transcription_device: str = DEFAULT_TRANSCRIPTION_DEVICE
    #: `auto` | tiny|base|small|medium|large-v3.
    transcription_model: str = DEFAULT_TRANSCRIPTION_MODEL
    #: Source language of the film, or `auto` to let Whisper detect it.
    transcription_language: str = DEFAULT_TRANSCRIPTION_LANGUAGE
    #: One transcription job stops after this many seconds.
    transcription_max_seconds: float = DEFAULT_TRANSCRIPTION_MAX_SECONDS
    #: `wait` yields the GPU to Jellyfin; `off` runs anyway.
    transcription_yield: str = DEFAULT_TRANSCRIPTION_YIELD

    @property
    def translation_enabled(self) -> bool:
        """True unless `TRANSLATION_ENGINE=off`."""
        return self.translation_engine != "off"

    @property
    def generation_enabled(self) -> bool:
        """True unless `TRANSCRIPTION=off` (T14, L43)."""
        return self.transcription != "off"

    @property
    def transcription_models_dir(self) -> Path:
        """Where faster-whisper downloads its models (`STATE_DIR/models`)."""
        return Path(self.state_dir) / DEFAULT_TRANSCRIPTION_MODELS_SUBDIR

    @property
    def sync_enabled(self) -> bool:
        """True unless `SUBTITLE_SYNC=off` (exact T11 behaviour)."""
        return self.subtitle_sync != "off"

    @property
    def opensubtitles_configured(self) -> bool:
        """True when the API key, the username and the password are all set."""
        return bool(
            self.opensubtitles_api_key
            and self.opensubtitles_username
            and self.opensubtitles_password
        )

    @property
    def token_source(self) -> str:
        """Where the bearer token comes from, for the startup log line."""
        return "env" if self.worker_token else str(self.worker_token_file)


def load_config(env: Mapping[str, str] | None = None) -> Config:
    """Build a `Config` from `env` (defaults to `os.environ`)."""
    values = os.environ if env is None else env

    def text(name: str) -> str:
        return (values.get(name) or "").strip()

    backend_url = text("BACKEND_URL") or DEFAULT_BACKEND_URL
    languages = parse_languages(text("SUBTITLE_LANGUAGES")) or parse_languages(
        DEFAULT_LANGUAGES
    )

    return Config(
        backend_url=backend_url.rstrip("/"),
        worker_token=text("WORKER_TOKEN") or None,
        worker_token_file=Path(text("WORKER_TOKEN_FILE") or DEFAULT_TOKEN_FILE),
        languages=languages,
        poll_seconds=_positive_seconds(
            values.get("WORKER_POLL_SECONDS"), DEFAULT_POLL_SECONDS
        ),
        library_dir=Path(text("LIBRARY_DIR") or DEFAULT_LIBRARY_DIR),
        state_dir=Path(text("STATE_DIR") or DEFAULT_STATE_DIR),
        opensubtitles_api_key=text("OPENSUBTITLES_API_KEY") or None,
        opensubtitles_username=text("OPENSUBTITLES_USERNAME") or None,
        opensubtitles_password=text("OPENSUBTITLES_PASSWORD") or None,
        opensubtitles_base_url=(
            text("OPENSUBTITLES_BASE_URL") or DEFAULT_OPENSUBTITLES_BASE_URL
        ).rstrip("/"),
        subtitle_sync=_choice(
            values.get("SUBTITLE_SYNC"), SUBTITLE_SYNC_MODES, DEFAULT_SUBTITLE_SYNC
        ),
        subtitle_min_score=_fraction(
            values.get("SUBTITLE_MIN_SCORE"), DEFAULT_SUBTITLE_MIN_SCORE
        ),
        subtitle_max_candidates=_positive_int(
            values.get("SUBTITLE_MAX_CANDIDATES"), DEFAULT_SUBTITLE_MAX_CANDIDATES
        ),
        subtitle_sync_timeout_seconds=_positive_seconds(
            values.get("SUBTITLE_SYNC_TIMEOUT_SECONDS"),
            DEFAULT_SUBTITLE_SYNC_TIMEOUT_SECONDS,
        ),
        vad_aggressiveness=_bounded_int(
            values.get("VAD_AGGRESSIVENESS"), DEFAULT_VAD_AGGRESSIVENESS, 0, 3
        ),
        alass_split_penalty=_bounded_float(
            values.get("ALASS_SPLIT_PENALTY"),
            DEFAULT_SUBTITLE_ALASS_SPLIT_PENALTY,
            MIN_SPLIT_PENALTY,
            MAX_SPLIT_PENALTY,
        ),
        subtitle_max_moved_fraction=_fraction(
            values.get("SUBTITLE_MAX_MOVED_FRACTION"),
            DEFAULT_SUBTITLE_MAX_MOVED_FRACTION,
        ),
        translation_engine=_choice(
            values.get("TRANSLATION_ENGINE"),
            TRANSLATION_ENGINES,
            DEFAULT_TRANSLATION_ENGINE,
        ),
        translation_model=text("TRANSLATION_MODEL") or None,
        translation_batch_size=_bounded_int(
            values.get("TRANSLATION_BATCH_SIZE"),
            DEFAULT_TRANSLATION_BATCH_SIZE,
            0,
            200,
        ),
        translation_threads=_bounded_int(
            values.get("TRANSLATION_THREADS"), DEFAULT_TRANSLATION_THREADS, 0, 64
        ),
        translation_max_seconds=_positive_seconds(
            values.get("TRANSLATION_MAX_SECONDS"), DEFAULT_TRANSLATION_MAX_SECONDS
        ),
        translation_models_dir=Path(
            text("TRANSLATION_MODELS_DIR") or DEFAULT_TRANSLATION_MODELS_DIR
        ),
        ollama_base_url=(
            text("OLLAMA_BASE_URL") or DEFAULT_OLLAMA_BASE_URL
        ).rstrip("/"),
        openai_base_url=(text("OPENAI_BASE_URL") or "").rstrip("/") or None,
        openai_api_key=text("OPENAI_API_KEY") or None,
        transcription=_choice(
            values.get("TRANSCRIPTION"), TRANSCRIPTION_MODES, DEFAULT_TRANSCRIPTION
        ),
        transcription_device=_choice(
            values.get("TRANSCRIPTION_DEVICE"),
            TRANSCRIPTION_DEVICES,
            DEFAULT_TRANSCRIPTION_DEVICE,
        ),
        transcription_model=text("TRANSCRIPTION_MODEL") or DEFAULT_TRANSCRIPTION_MODEL,
        transcription_language=text("TRANSCRIPTION_LANGUAGE")
        or DEFAULT_TRANSCRIPTION_LANGUAGE,
        transcription_max_seconds=_non_negative_seconds(
            values.get("TRANSCRIPTION_MAX_SECONDS"),
            DEFAULT_TRANSCRIPTION_MAX_SECONDS,
        ),
        transcription_yield=_choice(
            values.get("TRANSCRIPTION_YIELD"),
            TRANSCRIPTION_YIELD_MODES,
            DEFAULT_TRANSCRIPTION_YIELD,
        ),
    )
