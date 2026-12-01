"""The chat engines: one OpenAI-compatible client for Ollama and OpenAI (L40).

`ollama` (base `${OLLAMA_BASE_URL}/v1`, no key) and `openai-compatible`
(`OPENAI_BASE_URL` + `OPENAI_API_KEY`, which may be empty for a local
LM Studio / llama.cpp server) are the same request: a chat completion with a
system prompt that asks for a JSON array of translations, one string per cue.

Why a JSON array: it keeps the cue ↔ translation mapping explicit (a plain
numbered list invites the model to merge or drop a line) and its length is a
cheap correctness check. When the answer does not parse or has the wrong
length, the batch is halved and retried; at one cue a failure becomes
`TranslationFailed` and the cue keeps its source text.

Batches are `TRANSLATION_BATCH_SIZE` cues (default 40) plus the 3 preceding
cues as context, so pronouns and tone stay consistent across cue boundaries —
the thing the local sentence-level models cannot do.

Only the standard library is used (`urllib.request`), the api key travels in
the `Authorization` header, and neither the key nor the prompt is ever logged.
"""

from __future__ import annotations

import json
import logging
import socket
import urllib.error
import urllib.request
from typing import Any, Callable, Mapping, Sequence

from .base import (
    TranslationFailed,
    TranslationTimeout,
    TranslationUnavailable,
)

#: Cues per request: enough context, small enough to keep the answer aligned.
DEFAULT_BATCH_SIZE = 40
#: Preceding cues sent as context.
CONTEXT_CUES = 3
#: A 40-cue request on a local 8B model can take a while, but not minutes.
DEFAULT_REQUEST_TIMEOUT = 180.0
#: Statuses that mean "this engine will not work until it is reconfigured".
UNAVAILABLE_STATUSES = frozenset({401, 403, 404})
#: The system prompt: shape, not style, because the parser depends on it.
SYSTEM_PROMPT = (
    "You are a professional subtitle translator. Translate every cue from the "
    "source language into the target language.\n"
    "Rules:\n"
    "- Keep names, numbers and the original tone.\n"
    "- Never merge, split, reorder or drop cues.\n"
    "- Keep any existing punctuation and line content.\n"
    "Answer with ONLY a JSON array of exactly {count} strings: one translated "
    "cue per element, in the same order as the input, and nothing else. No "
    "explanation, no object, no markdown."
)

Opener = Callable[..., Any]


class ChatTranslator:
    """One chat-completions client for every OpenAI-compatible server."""

    def __init__(
        self,
        *,
        engine: str,
        base_url: str,
        model: str,
        api_key: str | None = None,
        batch_size: int = DEFAULT_BATCH_SIZE,
        request_timeout: float = DEFAULT_REQUEST_TIMEOUT,
        opener: Opener | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self.engine = engine
        self.base_url = (base_url or "").rstrip("/")
        self.model = model
        self.api_key = api_key or None
        self.batch_size = max(1, int(batch_size))
        self.request_timeout = float(request_timeout)
        self._opener = opener or urllib.request.urlopen
        self._log = logger or logging.getLogger("cinema_worker.translation.chat")

    # -- Translator ---------------------------------------------------------
    @property
    def endpoint(self) -> str:
        return f"{self.base_url}/chat/completions"

    def supports(self, src: str, tgt: str) -> bool:
        """A chat model is assumed to handle any pair it is prompted with."""
        return True

    def translate(
        self,
        texts: Sequence[str],
        src: str,
        tgt: str,
        *,
        context: Sequence[str] | None = None,
        no_repeat_ngram_size: int | None = None,
    ) -> list[str]:
        """Translate every text, in order (see the module docstring).

        `no_repeat_ngram_size` is accepted for the `Translator` protocol and
        ignored: repetition is prompted away, not sampled away.
        """
        items = [str(text) for text in texts]
        if not items:
            return []

        history = [str(line) for line in (context or ())][-CONTEXT_CUES:]
        translated: list[str] = []
        for start in range(0, len(items), self.batch_size):
            chunk = items[start : start + self.batch_size]
            translated.extend(self._translate_chunk(chunk, history, src, tgt))
            history = (history + chunk)[-CONTEXT_CUES:]
        self._log.info(
            "translated %d cue(s) in %d request(s) with %s (%s)",
            len(items),
            (len(items) + self.batch_size - 1) // self.batch_size,
            self.engine,
            self.model,
        )
        return translated

    def close(self) -> None:
        """Nothing to release: every request is its own connection."""
        return None

    # -- one chunk, with the halving fallback -------------------------------
    def _translate_chunk(
        self, chunk: Sequence[str], context: Sequence[str], src: str, tgt: str
    ) -> list[str]:
        try:
            return self._request(chunk, context, src, tgt)
        except TranslationFailed as exc:
            if len(chunk) <= 1:
                raise
            self._log.info(
                "answer for %d cue(s) was unusable (%s); retrying in halves",
                len(chunk),
                exc,
            )
            middle = len(chunk) // 2
            first = self._translate_chunk(chunk[:middle], context, src, tgt)
            second = self._translate_chunk(
                chunk[middle:],
                (list(context) + list(chunk[:middle]))[-CONTEXT_CUES:],
                src,
                tgt,
            )
            return first + second

    def _request(
        self, chunk: Sequence[str], context: Sequence[str], src: str, tgt: str
    ) -> list[str]:
        body = {
            "model": self.model,
            "messages": self._messages(chunk, context, src, tgt),
            "temperature": 0,
            "stream": False,
        }
        payload = self._post(json.dumps(body).encode("utf-8"))
        content = _content(payload)
        return _parse_array(content, len(chunk))

    def _messages(
        self, chunk: Sequence[str], context: Sequence[str], src: str, tgt: str
    ) -> list[dict[str, str]]:
        system = SYSTEM_PROMPT.format(count=len(chunk))
        lines: list[str] = []
        if context:
            lines.append(
                "Previous cues (context only, do not translate): "
                + " / ".join(context)
            )
        lines.append(
            f"Translate these {len(chunk)} cue(s) from {src} to {tgt}. "
            "The JSON array is the last line."
        )
        # The cue array is always the last line: the tests and the parser rely
        # on it, and it reads like a clean instruction for the model too.
        lines.append(json.dumps(list(chunk), ensure_ascii=False))
        return [
            {"role": "system", "content": system},
            {"role": "user", "content": "\n".join(lines)},
        ]

    # -- transport ----------------------------------------------------------
    def _post(self, data: bytes) -> Any:
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(
            self.endpoint, data=data, headers=headers, method="POST"
        )
        try:
            with self._opener(request, timeout=self.request_timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            status = int(getattr(exc, "code", 0) or 0)
            if status in UNAVAILABLE_STATUSES:
                raise TranslationUnavailable(
                    f"the chat engine answered HTTP {status}: check "
                    "TRANSLATION_MODEL, the base URL and the API key"
                ) from exc
            raise TranslationFailed(f"the chat engine answered HTTP {status}") from exc
        except urllib.error.URLError as exc:
            reason = getattr(exc, "reason", exc)
            if isinstance(reason, (TimeoutError, socket.timeout)):
                raise TranslationTimeout(
                    f"the chat engine did not answer within {self.request_timeout:.0f}s"
                ) from exc
            raise TranslationFailed(
                f"the chat engine is unreachable: {reason}"
            ) from exc
        except (TimeoutError, socket.timeout) as exc:
            raise TranslationTimeout(
                f"the chat engine did not answer within {self.request_timeout:.0f}s"
            ) from exc
        except OSError as exc:
            raise TranslationFailed(f"the chat engine failed: {exc}") from exc

        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise TranslationFailed("the chat engine did not answer JSON") from exc

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"ChatTranslator(engine={self.engine!r}, model={self.model!r})"


def _content(payload: Any) -> str:
    """The assistant text of an OpenAI-compatible response."""
    if not isinstance(payload, Mapping):
        raise TranslationFailed("the chat engine answered something that is not JSON")
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        raise TranslationFailed("the chat engine answered without choices")
    choice = choices[0]
    content: Any = None
    if isinstance(choice, Mapping):
        message = choice.get("message")
        if isinstance(message, Mapping):
            content = message.get("content")
        if content is None:
            content = choice.get("text")
    if isinstance(content, list):
        # Some servers stream content as typed parts.
        content = "".join(
            str(part.get("text", ""))
            for part in content
            if isinstance(part, Mapping)
        )
    if not isinstance(content, str) or not content.strip():
        raise TranslationFailed("the chat engine answered with no text")
    return content


def _parse_array(content: str, expected: int) -> list[str]:
    """Parse the JSON array of translations, checking its length and types."""
    text = content.strip()
    if text.startswith("```"):
        text = "\n".join(
            line for line in text.splitlines() if not line.strip().startswith("```")
        ).strip()
    start, end = text.find("["), text.rfind("]")
    if start < 0 or end <= start:
        raise TranslationFailed("the chat engine did not answer a JSON array")
    try:
        parsed = json.loads(text[start : end + 1])
    except json.JSONDecodeError as exc:
        raise TranslationFailed(
            "the chat engine answered a JSON array that does not parse"
        ) from exc
    if not isinstance(parsed, list):
        raise TranslationFailed("the chat engine did not answer a JSON array")
    if len(parsed) != expected:
        raise TranslationFailed(
            f"the chat engine returned {len(parsed)} text(s) for {expected} cue(s)"
        )
    if not all(isinstance(item, str) for item in parsed):
        raise TranslationFailed("the chat engine returned a non-string translation")
    return [item.strip() for item in parsed]


__all__ = [
    "ChatTranslator",
    "CONTEXT_CUES",
    "DEFAULT_BATCH_SIZE",
    "DEFAULT_REQUEST_TIMEOUT",
    "SYSTEM_PROMPT",
    "UNAVAILABLE_STATUSES",
]
