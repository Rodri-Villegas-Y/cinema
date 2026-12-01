"""`build_translator(config)`: `TRANSLATION_ENGINE` → an engine or nothing (L40).

    local               OPUS-MT models converted in the image (CPU, int8, free)
    ollama              a chat model served by Ollama (`${OLLAMA_BASE_URL}/v1`)
    openai-compatible   any OpenAI-compatible API (`OPENAI_BASE_URL` + key)
    off                 no translation stage at all

A misconfigured chat engine raises `TranslationUnavailable` instead of
returning a half-built client: the worker logs it once and runs without the
`translate` stage, so a broken translation setting never blocks subtitles.
"""

from __future__ import annotations

import logging
from typing import Any

from .base import TranslationUnavailable, normalize_code
from .chat import DEFAULT_BATCH_SIZE as CHAT_BATCH_SIZE
from .chat import ChatTranslator
from .local import DEFAULT_MODELS_DIR, LOCAL_BATCH_SIZE, LocalTranslator

#: The closed set of `TRANSLATION_ENGINE` values.
LOCAL_ENGINE = "local"
OLLAMA_ENGINE = "ollama"
OPENAI_COMPATIBLE_ENGINE = "openai-compatible"
OFF_ENGINE = "off"
ENGINES = (LOCAL_ENGINE, OLLAMA_ENGINE, OPENAI_COMPATIBLE_ENGINE, OFF_ENGINE)
#: Ollama speaks the OpenAI API under `/v1`.
OLLAMA_API_SUFFIX = "/v1"
#: Used when neither the config nor the environment names an Ollama host.
DEFAULT_OLLAMA_BASE_URL = "http://ollama:11434"


def build_translator(
    config: Any, *, logger: logging.Logger | None = None
) -> LocalTranslator | ChatTranslator | None:
    """Build the configured engine, or `None` when translation is off."""
    log = logger or logging.getLogger("cinema_worker.translation.factory")
    engine = normalize_code(getattr(config, "translation_engine", LOCAL_ENGINE))
    engine = engine or LOCAL_ENGINE

    if engine == OFF_ENGINE:
        return None
    if engine == LOCAL_ENGINE:
        return LocalTranslator(
            models_dir=getattr(config, "translation_models_dir", DEFAULT_MODELS_DIR),
            threads=int(getattr(config, "translation_threads", 0) or 0),
            batch_size=_batch_size(config, LOCAL_BATCH_SIZE),
            logger=log.getChild("local") if hasattr(log, "getChild") else log,
        )
    if engine not in (OLLAMA_ENGINE, OPENAI_COMPATIBLE_ENGINE):
        raise TranslationUnavailable(
            f"unknown TRANSLATION_ENGINE {engine!r} (use one of: {', '.join(ENGINES)})"
        )

    model = _text(getattr(config, "translation_model", None))
    if not model:
        raise TranslationUnavailable(
            f"TRANSLATION_ENGINE={engine} needs TRANSLATION_MODEL"
        )

    if engine == OLLAMA_ENGINE:
        base = _text(getattr(config, "ollama_base_url", None)) or DEFAULT_OLLAMA_BASE_URL
        base_url = base.rstrip("/")
        if not base_url.endswith(OLLAMA_API_SUFFIX):
            base_url = f"{base_url}{OLLAMA_API_SUFFIX}"
        api_key = None
    else:
        base_url = _text(getattr(config, "openai_base_url", None)).rstrip("/")
        if not base_url:
            raise TranslationUnavailable(
                "TRANSLATION_ENGINE=openai-compatible needs OPENAI_BASE_URL"
            )
        api_key = _text(getattr(config, "openai_api_key", None)) or None

    return ChatTranslator(
        engine=engine,
        base_url=base_url,
        model=model,
        api_key=api_key,
        batch_size=_batch_size(config, CHAT_BATCH_SIZE),
        logger=log.getChild("chat") if hasattr(log, "getChild") else log,
    )


def _batch_size(config: Any, engine_default: int) -> int:
    """`TRANSLATION_BATCH_SIZE`, or the engine's own default when it is 0."""
    try:
        value = int(getattr(config, "translation_batch_size", 0) or 0)
    except (TypeError, ValueError):
        return engine_default
    return value if value > 0 else engine_default


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


__all__ = [
    "build_translator",
    "DEFAULT_OLLAMA_BASE_URL",
    "ENGINES",
    "LOCAL_ENGINE",
    "OFF_ENGINE",
    "OLLAMA_ENGINE",
    "OPENAI_COMPATIBLE_ENGINE",
]
