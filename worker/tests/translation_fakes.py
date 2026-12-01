"""Fakes for the T13 translation tests (design L40).

Nothing here imports `ctranslate2`, `sentencepiece` or `torch`, so the whole
translation suite runs on a host without those packages: the visible seams are
the constructor arguments the production classes already take.

- `FakeTranslator` is a `Translator`: records every call (texts, context,
  `no_repeat_ngram_size`) and maps text with a function or a dict.
- `FakeSentencePiece` and `FakeCt2Backend` stand in for the two libraries the
  local engine loads, returning a deterministic "translation" that carries the
  target language of the model, so a pivot is visible in the output.
- `model_dir` writes the layout the image builds (`model.bin`, `source.spm`,
  `target.spm`, `meta.json`) so pair discovery is exercised, not mocked.
- `FakeChatServer` is a real HTTP server on an ephemeral port speaking the
  OpenAI chat-completions shape, so the chat client's urllib code is real.
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Mapping

#: Token the fake `sentencepiece` decoder appends to every model output.
TOKEN_SEPARATOR = "|"


class Call:
    """One `Translator.translate` call, as the fake saw it."""

    def __init__(self, texts, src, tgt, context, no_repeat_ngram_size):
        self.texts = list(texts)
        self.src = src
        self.tgt = tgt
        self.context = None if context is None else list(context)
        self.no_repeat_ngram_size = no_repeat_ngram_size

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<Call {self.texts!r} {self.src}->{self.tgt}>"


class FakeTranslator:
    """A `Translator` that records calls and maps text deterministically.

    `mapper` is either a callable `text -> text` or a mapping `text -> text`;
    unknown texts of a mapping fall back to upper case. `error` may be an
    exception instance or a callable taking the batch and returning one (or
    `None` to succeed), which is how the tests script partial failures.
    """

    def __init__(
        self,
        mapper: Callable[[str], str] | Mapping[str, str] | None = None,
        *,
        engine: str = "fake",
        model: str | None = "fake-model",
        pairs: Any = None,
        error: BaseException | Callable[[list[str]], BaseException | None] | None = None,
    ):
        if mapper is None:
            self._map: Callable[[str], str] = str.upper
        elif isinstance(mapper, Mapping):
            self._map = lambda text: mapper.get(text, text.upper())
        else:
            self._map = mapper
        self.engine = engine
        self.model = model
        self.pairs = pairs
        self.error = error
        self.calls: list[Call] = []

    # -- Translator ---------------------------------------------------------
    def translate(
        self,
        texts,
        src: str,
        tgt: str,
        *,
        context=None,
        no_repeat_ngram_size: int | None = None,
    ) -> list[str]:
        texts = list(texts)
        self.calls.append(Call(texts, src, tgt, context, no_repeat_ngram_size))
        if self.error is not None:
            failure = self.error(texts) if callable(self.error) else self.error
            if failure is not None:
                raise failure
        return [self._map(text) for text in texts]

    def supports(self, src: str, tgt: str) -> bool:
        if self.pairs is None:
            return True
        return (src, tgt) in self.pairs

    def close(self) -> None:  # pragma: no cover - nothing to close
        return None

    # -- assertions helpers -------------------------------------------------
    @property
    def batches(self) -> list[list[str]]:
        return [call.texts for call in self.calls]


class FakeSentencePiece:
    """`sentencepiece.SentencePieceProcessor` look-alike.

    Encoding is whitespace tokenisation, decoding joins with a space and
    prefixes every token with the language of the model side, so a translated
    text carries the model that produced it.
    """

    def __init__(self, path: str | Path, language: str):
        self.path = Path(path)
        self.language = language
        self.encoded: list[str] = []
        self.decoded: list[list[str]] = []

    def encode(self, text: str, out_type=str):  # noqa: ANN001 - mirror the real API
        self.encoded.append(text)
        return text.split()

    def decode(self, tokens) -> str:
        tokens = list(tokens)
        self.decoded.append(tokens)
        return " ".join(tokens)


class FakeCt2Translator:
    """`ctranslate2.Translator` look-alike bound to one model directory."""

    def __init__(self, model_dir: str | Path, *, target: str, **kwargs):
        self.model_dir = Path(model_dir)
        self.target = target
        self.kwargs = kwargs
        self.batches: list[list[list[str]]] = []
        self.options: list[dict[str, Any]] = []

    def translate_batch(self, token_lists, **options):  # noqa: ANN001 - real API
        self.batches.append([list(tokens) for tokens in token_lists])
        self.options.append(dict(options))
        return [
            FakeResult(
                [
                    f"{self.target}{TOKEN_SEPARATOR}{token}"
                    for token in tokens
                    if token != "</s>"
                ]
            )
            for tokens in token_lists
        ]


class FakeResult:
    """One entry of `translate_batch`'s return value."""

    def __init__(self, hypothesis):
        self.hypotheses = [list(hypothesis)]


class FakeCt2Backend:
    """Factory for `FakeCt2Translator` instances, keyed by model dir name.

    The target language is read from the directory name (`opus-mt-<src>-<tgt>`
    or plain `<src>-<tgt>`), so two hops of a pivot are distinguishable. A
    model name listed in `failing` raises `RuntimeError`, which the local
    engine must surface as `TranslationFailed`.
    """

    def __init__(self, *, failing: set[str] | None = None):
        self.instances: list[FakeCt2Translator] = []
        self.failing = {name for name in (failing or set())}

    def __call__(self, model_dir, **kwargs):  # noqa: ANN001 - injected factory
        path = Path(model_dir)
        name = path.name
        if f"opus-mt-{name}" in self.failing or name in self.failing:
            raise RuntimeError(f"cannot load {name}")
        pair = path.name.removeprefix("opus-mt-")
        target = pair.partition("-")[2] or pair
        instance = FakeCt2Translator(path, target=target, **kwargs)
        self.instances.append(instance)
        return instance

    @property
    def names(self) -> list[str]:
        return [instance.model_dir.name for instance in self.instances]


class FakeSpBackend:
    """Factory for `FakeSentencePiece`, one per (path, side)."""

    def __init__(self):
        self.instances: list[FakeSentencePiece] = []

    def __call__(self, path, *, side="source"):  # noqa: ANN001 - injected factory
        path = Path(path)
        language = path.stem  # source.spm / target.spm
        instance = FakeSentencePiece(path, language=language)
        self.instances.append(instance)
        return instance


def model_dir(
    root: str | Path,
    pair: str,
    *,
    meta: bool = True,
    repository: str | None = None,
) -> Path:
    """Create `<root>/opus-mt-<pair>` with the files the image produces."""
    path = Path(root) / f"opus-mt-{pair}"
    path.mkdir(parents=True, exist_ok=True)
    (path / "model.bin").write_bytes(b"")
    (path / "source.spm").write_bytes(b"")
    (path / "target.spm").write_bytes(b"")
    if meta:
        payload = {
            "pair": pair,
            "source": pair.partition("-")[0],
            "target": pair.partition("-")[2],
            "repository": repository or f"Helsinki-NLP/opus-mt-{pair}",
            "license": "Apache-2.0",
            "converter": "ct2-transformers-converter",
        }
        (path / "meta.json").write_text(json.dumps(payload), encoding="utf-8")
    return path


class ChatRequest:
    """One request the fake chat server received."""

    def __init__(self, path: str, headers: dict[str, str], body: dict[str, Any]):
        self.path = path
        self.headers = headers
        self.body = body

    @property
    def authorization(self) -> str | None:
        return self.headers.get("authorization")

    def stringify(self) -> str:
        return json.dumps(self.body)

    @property
    def cues(self) -> list[str]:
        """The cue array the client put on the last line of the user message."""
        content = self.body["messages"][-1]["content"]
        return json.loads(content.strip().splitlines()[-1])


def chat_answer(mapper: Callable[[str], str] | None = None, *, content=None):
    """A responder that answers a well-formed JSON array for the cues asked."""

    def responder(request: ChatRequest):
        texts = request.cues
        translate = mapper or str.upper
        value = content if content is not None else json.dumps(
            [translate(text) for text in texts], ensure_ascii=False
        )
        return 200, {"choices": [{"message": {"role": "assistant", "content": value}}]}

    return responder


class FakeChatServer:
    """`http.server` speaking the OpenAI chat-completions shape.

    `responder(request)` returns `(status, payload)`. Every request is kept for
    assertions (path, headers, body) so tests can prove the api key is sent in
    the header and never appears in the logs.
    """

    def __init__(self, responder=None):
        self.requests: list[ChatRequest] = []
        self.responder = responder or chat_answer()
        self._lock = threading.Lock()
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self._server.daemon_threads = True
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            kwargs={"poll_interval": 0.01},
            daemon=True,
        )

    def start(self) -> "FakeChatServer":
        self._thread.start()
        return self

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)

    @property
    def base_url(self) -> str:
        host, port = self._server.server_address[:2]
        return f"http://{host}:{port}"

    def paths(self) -> list[str]:
        with self._lock:
            return [request.path for request in self.requests]

    def _handler(self):
        server = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self):  # noqa: N802 - http.server naming
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b"{}"
                try:
                    body = json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    body = {}
                request = ChatRequest(
                    self.path,
                    {key.lower(): value for key, value in self.headers.items()},
                    body,
                )
                with server._lock:
                    server.requests.append(request)
                status, payload = server.responder(request)
                if payload is None:
                    data = b""
                elif isinstance(payload, bytes):
                    data = payload
                else:
                    data = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                if data:
                    self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                try:
                    if data:
                        self.wfile.write(data)
                except OSError:  # the client gave up (timeout test)
                    # The client gave up (the timeout test): expected.
                    pass

            def log_message(self, *_args):  # silence the test output
                pass

        return Handler


__all__ = [
    "Call",
    "chat_answer",
    "ChatRequest",
    "FakeChatServer",
    "FakeCt2Backend",
    "FakeCt2Translator",
    "FakeResult",
    "FakeSentencePiece",
    "FakeSpBackend",
    "FakeTranslator",
    "model_dir",
    "TOKEN_SEPARATOR",
]
