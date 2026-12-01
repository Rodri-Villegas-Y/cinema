"""The translation seam: one protocol and four typed errors (T13, design L40).

Everything above this module (the cue handling, the stage, the CLI) talks to a
`Translator` and never to a specific engine, so the local CTranslate2 models and
the chat engines are interchangeable — and replaceable in tests.

`translate` takes *plain text* units — one sentence each since T13b (formatting
tags and position markers are stripped by `cues.py` before the call and
re-applied after it) — and returns one string per input, in the same order.

Errors are typed because the callers react differently:

- `TranslationUnavailable` — the engine cannot run at all (library missing, no
  model configured, credentials rejected). Nothing to retry per cue.
- `UnsupportedPair` — this engine has no model for `src → tgt`.
- `TranslationFailed` — this batch (or this sentence) failed; the cue keeps its
  source text and its sentences are counted in `kept_source`.
- `TranslationTimeout` — the job deadline passed (or the request timed out);
  the stage gives up and delivers the source-language track instead.
"""

from __future__ import annotations

from typing import Protocol, Sequence, runtime_checkable


class TranslationError(Exception):
    """Base class for every translation failure."""


class TranslationUnavailable(TranslationError):
    """The engine cannot run here (missing library, no model, bad credentials)."""


class UnsupportedPair(TranslationError):
    """The engine has no model for this source/target pair."""


class TranslationFailed(TranslationError):
    """One batch or one cue could not be translated (keep the source text)."""


class TranslationTimeout(TranslationError):
    """The deadline passed, or the engine did not answer in time."""


@runtime_checkable
class Translator(Protocol):
    """What every engine (local models, chat servers) implements.

    `engine` is the `TRANSLATION_ENGINE` value (`local`, `ollama`,
    `openai-compatible`) and `model` names the model, both for the stats line.
    `context` carries the preceding cues; engines that cannot use them (the
    local sentence-level models) ignore it.
    """

    engine: str
    model: str | None

    def translate(
        self,
        texts: Sequence[str],
        src: str,
        tgt: str,
        *,
        context: Sequence[str] | None = None,
        no_repeat_ngram_size: int | None = None,
    ) -> list[str]:
        """Translate every text from `src` to `tgt`, same order, same count."""

    def supports(self, src: str, tgt: str) -> bool:
        """True when this engine can translate `src` to `tgt` at all."""

    def close(self) -> None:
        """Release whatever the engine holds (idempotent)."""


def normalize_code(value: object) -> str:
    """`" EN "` → `"en"`; anything that is not a string becomes `""`."""
    return value.strip().lower() if isinstance(value, str) else ""


def engine_of(translator: object) -> str:
    """The engine name for the stats line (a class name when unset)."""
    name = getattr(translator, "engine", None)
    if isinstance(name, str) and name:
        return name
    return type(translator).__name__


def model_of(translator: object) -> str | None:
    """The model name for the stats line, or `None`."""
    name = getattr(translator, "model", None)
    return name if isinstance(name, str) and name else None


def supports(translator: object, src: str, tgt: str) -> bool:
    """`translator.supports(src, tgt)`, assuming "yes" when it does not say."""
    checker = getattr(translator, "supports", None)
    if not callable(checker):
        return True
    try:
        return bool(checker(src, tgt))
    except TranslationError:
        raise
    except Exception:  # pragma: no cover - a broken engine must not crash us
        return False


__all__ = [
    "engine_of",
    "model_of",
    "normalize_code",
    "supports",
    "Translator",
    "TranslationError",
    "TranslationFailed",
    "TranslationTimeout",
    "TranslationUnavailable",
    "UnsupportedPair",
]
