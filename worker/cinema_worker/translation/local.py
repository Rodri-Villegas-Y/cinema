"""The `local` engine: Helsinki-NLP OPUS-MT on CTranslate2 (T13, design L40).

The models are converted at image build time (`ct2-transformers-converter
--quantization int8`) into `/opt/models/opus-mt-<src>-<tgt>`, each with
`model.bin`, `source.spm`, `target.spm` and a `meta.json` attribution stub. The
final image therefore needs only `ctranslate2` and `sentencepiece`: no torch, no
transformers, no GPU.

Why OPUS-MT: pair-specific Marian models, ~150 MB per pair int8, Apache-2.0
(attribution in the README). NLLB-200, the obvious multilingual alternative, is
CC-BY-NC-4.0 and cannot be the default of an AGPL repository.

Marian flow (the CTranslate2 docs' Marian recipe):

    source_tokens = sp_source.encode(text, out_type=str) + ["</s>"]
    results = translator.translate_batch([source_tokens], beam_size=4, ...)
    text = sp_target.decode(results[0].hypotheses[0])

A missing direct pair is pivoted through English when both legs exist
(`ko-en` + `en-es` for a Korean film wanted in Spanish), which is exactly the
T14 path too. Models load lazily and stay cached; `TRANSLATION_THREADS` maps to
CTranslate2's `intra_threads` (0 = automatic).

This engine is sentence-level: each text it is given is translated on its own,
without the surrounding dialogue. `translation/cues.py` therefore hands it one
sentence at a time (T13b): a cue that holds several sentences used to lose all
but one of them, because Marian stops after the first. That is a known quality
limit (the chat engines get the preceding units as context); see the README.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

from .base import (
    TranslationFailed,
    TranslationUnavailable,
    UnsupportedPair,
    normalize_code,
)

#: Where the image puts the converted models (compose passes it through).
DEFAULT_MODELS_DIR = Path("/opt/models")
#: Directory naming convention written by the build (`opus-mt-<src>-<tgt>`).
MODEL_PREFIX = "opus-mt-"
#: Cues per `translate_batch` call; local models are tuned for short batches.
LOCAL_BATCH_SIZE = 16
#: CTranslate2 decoding: a beam of 4 is the usual quality/latency compromise.
DEFAULT_BEAM_SIZE = 4
#: Hard cap on generated tokens per cue (a cue is two lines, ~42 chars each).
DEFAULT_MAX_DECODING_LENGTH = 512
#: Marian expects the end-of-sequence token at the end of the source tokens.
EOS_TOKEN = "</s>"
#: Tokens that must never be decoded into the visible text.
SPECIAL_TOKENS = frozenset({"</s>", "<pad>", "<s>", "<unk>"})
#: The pivot language when `src → tgt` has no model of its own.
PIVOT_LANGUAGE = "en"
#: CPU int8 is the point of the whole design: no GPU, ~150 MB per pair.
DEFAULT_DEVICE = "cpu"
DEFAULT_COMPUTE_TYPE = "int8"

TranslatorFactory = Callable[..., Any]
SentencePieceFactory = Callable[..., Any]


@dataclass
class _LoadedModel:
    """One loaded pair: the CTranslate2 translator and both tokenizers."""

    name: str
    translator: Any
    source: Any
    target: Any


def _ctranslate2_translator(model_dir: str, **kwargs) -> Any:
    """Default factory: `ctranslate2.Translator`, imported on first use."""
    try:
        import ctranslate2
    except ImportError as exc:  # the host without the image's wheels
        raise TranslationUnavailable(
            "the local translation engine needs ctranslate2 and sentencepiece; "
            "run it in the worker image or switch TRANSLATION_ENGINE"
        ) from exc
    return ctranslate2.Translator(model_dir, **kwargs)


def _sentencepiece_processor(path: str, *, side: str = "source") -> Any:
    """Default factory: a `sentencepiece` processor for one side of a pair."""
    try:
        import sentencepiece as spm
    except ImportError as exc:  # pragma: no cover - covered by the factory test
        raise TranslationUnavailable(
            "the local translation engine needs sentencepiece; run it in the "
            "worker image or switch TRANSLATION_ENGINE"
        ) from exc
    return spm.SentencePieceProcessor(model_file=path)


def _pair_from_name(name: str, meta: Mapping[str, Any] | None) -> tuple[str, str] | None:
    """The `(src, tgt)` of one model directory.

    `meta.json` wins (it is written by the build from the source repository),
    otherwise the directory name `opus-mt-<src>-<tgt>` is parsed. Anything that
    does not describe exactly two language codes is not a model of ours.
    """
    if isinstance(meta, Mapping):
        pair = meta.get("pair")
        if isinstance(pair, str) and "-" in pair:
            src, _, tgt = pair.partition("-")
            source, target = normalize_code(src), normalize_code(tgt)
            if source and target and source != target:
                return source, target
        source = normalize_code(meta.get("source"))
        target = normalize_code(meta.get("target"))
        if source and target and source != target:
            return source, target

    remainder = name[len(MODEL_PREFIX) :]
    src, separator, tgt = remainder.partition("-")
    source, target = normalize_code(src), normalize_code(tgt)
    if not separator or not source or not target or source == target:
        return None
    return source, target


def _read_meta(path: Path) -> Mapping[str, Any] | None:
    try:
        payload = json.loads((path / "meta.json").read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    return payload if isinstance(payload, Mapping) else None


def available_pairs(models_dir: str | Path | None = None) -> tuple[str, ...]:
    """The `src-tgt` pairs present under `models_dir`, sorted (build metadata of
    the CLI `pairs` command)."""
    root = Path(models_dir or DEFAULT_MODELS_DIR)
    try:
        entries = sorted(root.iterdir())
    except OSError:
        return ()
    pairs: list[str] = []
    for entry in entries:
        if not entry.is_dir() or not entry.name.startswith(MODEL_PREFIX):
            continue
        pair = _pair_from_name(entry.name, _read_meta(entry))
        if pair is not None:
            name = f"{pair[0]}-{pair[1]}"
            if name not in pairs:
                pairs.append(name)
    return tuple(pairs)


class LocalTranslator:
    """OPUS-MT models in CTranslate2, discovered from one directory."""

    engine = "local"

    def __init__(
        self,
        *,
        models_dir: str | Path | None = None,
        threads: int = 0,
        batch_size: int = LOCAL_BATCH_SIZE,
        device: str = DEFAULT_DEVICE,
        compute_type: str = DEFAULT_COMPUTE_TYPE,
        beam_size: int = DEFAULT_BEAM_SIZE,
        max_decoding_length: int = DEFAULT_MAX_DECODING_LENGTH,
        translator_factory: TranslatorFactory | None = None,
        sentencepiece_factory: SentencePieceFactory | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self.models_dir = Path(models_dir or DEFAULT_MODELS_DIR)
        self.threads = max(0, int(threads))
        self.batch_size = max(1, int(batch_size))
        self.device = device
        self.compute_type = compute_type
        self.beam_size = max(1, int(beam_size))
        self.max_decoding_length = max(16, int(max_decoding_length))
        self._translator_factory = translator_factory or _ctranslate2_translator
        self._sentencepiece_factory = (
            sentencepiece_factory or _sentencepiece_processor
        )
        self._log = logger or logging.getLogger("cinema_worker.translation.local")
        self._pairs: dict[tuple[str, str], Path] | None = None
        self._models: dict[str, _LoadedModel] = {}
        self._last_models: list[str] = []

    # -- discovery ---------------------------------------------------------
    def _discover(self) -> dict[tuple[str, str], Path]:
        if self._pairs is not None:
            return self._pairs
        found: dict[tuple[str, str], Path] = {}
        try:
            entries = sorted(self.models_dir.iterdir())
        except OSError:
            entries = []
        for entry in entries:
            if not entry.is_dir() or not entry.name.startswith(MODEL_PREFIX):
                continue
            pair = _pair_from_name(entry.name, _read_meta(entry))
            if pair is None:
                self._log.warning(
                    "ignoring %r: not an opus-mt-<src>-<tgt> model directory",
                    entry.name,
                )
                continue
            found[pair] = entry
        self._pairs = found
        return found

    def pairs(self) -> tuple[str, ...]:
        """The `src-tgt` pairs this engine can do directly, sorted."""
        return tuple(f"{src}-{tgt}" for src, tgt in sorted(self._discover()))

    def route(self, src: str, tgt: str) -> list[tuple[str, str]]:
        """The legs to translate with: `[(src, tgt)]`, or via English."""
        source, target = normalize_code(src), normalize_code(tgt)
        if not source or not target or source == target:
            raise UnsupportedPair(f"cannot translate {src!r} to {tgt!r}")
        available = self._discover()
        if (source, target) in available:
            return [(source, target)]
        if (
            PIVOT_LANGUAGE not in (source, target)
            and (source, PIVOT_LANGUAGE) in available
            and (PIVOT_LANGUAGE, target) in available
        ):
            return [(source, PIVOT_LANGUAGE), (PIVOT_LANGUAGE, target)]
        raise UnsupportedPair(
            f"no opus-mt model for {source}-{target} (have: "
            f"{', '.join(self.pairs()) or 'nothing'})"
        )

    def supports(self, src: str, tgt: str) -> bool:
        try:
            self.route(src, tgt)
        except UnsupportedPair:
            return False
        return True

    # -- model loading -----------------------------------------------------
    def _load(self, src: str, tgt: str) -> _LoadedModel:
        path = self._discover().get((src, tgt))
        if path is None:  # pragma: no cover - `route` already checked
            raise UnsupportedPair(f"no model for {src}-{tgt}")
        cached = self._models.get(path.name)
        if cached is not None:
            return cached
        self._log.info("loading translation model %s", path.name)
        try:
            translator = self._translator_factory(
                str(path),
                device=self.device,
                compute_type=self.compute_type,
                inter_threads=1,
                intra_threads=self.threads,
            )
            source = self._sentencepiece_factory(
                str(path / "source.spm"), side="source"
            )
            target = self._sentencepiece_factory(
                str(path / "target.spm"), side="target"
            )
        except TranslationUnavailable:
            raise
        except ImportError as exc:
            raise TranslationUnavailable(
                "the local translation engine needs ctranslate2 and sentencepiece"
            ) from exc
        except OSError as exc:
            raise TranslationUnavailable(
                f"cannot read the translation model {path.name}: {exc}"
            ) from exc
        except Exception as exc:
            raise TranslationFailed(
                f"cannot load the translation model {path.name}: "
                f"{type(exc).__name__}: {exc}"
            ) from exc
        model = _LoadedModel(
            name=path.name, translator=translator, source=source, target=target
        )
        self._models[path.name] = model
        return model

    # -- translation -------------------------------------------------------
    @property
    def model(self) -> str | None:
        """The model(s) the last call used, e.g. `opus-mt-ko-en→opus-mt-en-es`."""
        if self._last_models:
            return "→".join(self._last_models)
        pairs = self.pairs()
        return f"{MODEL_PREFIX}{pairs[0]}" if pairs else None

    def translate(
        self,
        texts: Sequence[str],
        src: str,
        tgt: str,
        *,
        context: Sequence[str] | None = None,
        no_repeat_ngram_size: int | None = None,
        beam_size: int | None = None,
        max_decoding_length: int | None = None,
    ) -> list[str]:
        """Translate every text through the model route for `src → tgt`.

        `context` is accepted and ignored: Marian models translate one sentence
        at a time and have no window for the previous cues.
        """
        items = [str(text) for text in texts]
        if not items:
            return []
        legs = self.route(src, tgt)
        values = items
        for leg_src, leg_tgt in legs:
            values = self._translate_leg(
                values,
                leg_src,
                leg_tgt,
                no_repeat_ngram_size=no_repeat_ngram_size,
                beam_size=beam_size or self.beam_size,
                max_decoding_length=max_decoding_length or self.max_decoding_length,
            )
        self._last_models = [f"{MODEL_PREFIX}{a}-{b}" for a, b in legs]
        return values

    def _translate_leg(
        self,
        texts: Sequence[str],
        src: str,
        tgt: str,
        *,
        no_repeat_ngram_size: int | None,
        beam_size: int,
        max_decoding_length: int,
    ) -> list[str]:
        model = self._load(src, tgt)
        options: dict[str, Any] = {
            "beam_size": beam_size,
            "max_decoding_length": max_decoding_length,
        }
        if no_repeat_ngram_size:
            options["no_repeat_ngram_size"] = int(no_repeat_ngram_size)

        tokens = [
            list(model.source.encode(text, out_type=str)) + [EOS_TOKEN]
            for text in texts
        ]
        translated: list[str] = []
        for start in range(0, len(tokens), self.batch_size):
            chunk = tokens[start : start + self.batch_size]
            try:
                results = model.translator.translate_batch(chunk, **options)
            except Exception as exc:
                raise TranslationFailed(
                    f"{model.name} failed: {type(exc).__name__}: {exc}"
                ) from exc
            if results is None or len(results) != len(chunk):
                raise TranslationFailed(
                    f"{model.name} returned the wrong number of results"
                )
            for result in results:
                translated.append(
                    model.target.decode(_hypothesis(result, model.name))
                )
        return translated

    def close(self) -> None:
        """Release the loaded models (idempotent; the next call reloads)."""
        self._models.clear()

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"LocalTranslator(models_dir={str(self.models_dir)!r})"


def _hypothesis(result: Any, name: str) -> list[str]:
    """The first hypothesis of one `translate_batch` result, without specials."""
    hypotheses = getattr(result, "hypotheses", None)
    if not isinstance(hypotheses, list) or not hypotheses:
        raise TranslationFailed(f"{name} returned a result without a hypothesis")
    tokens = hypotheses[0]
    if not isinstance(tokens, list):
        raise TranslationFailed(f"{name} returned a malformed hypothesis")
    return [str(token) for token in tokens if str(token) not in SPECIAL_TOKENS]


__all__ = [
    "available_pairs",
    "DEFAULT_BEAM_SIZE",
    "DEFAULT_COMPUTE_TYPE",
    "DEFAULT_DEVICE",
    "DEFAULT_MAX_DECODING_LENGTH",
    "DEFAULT_MODELS_DIR",
    "LOCAL_BATCH_SIZE",
    "LocalTranslator",
    "MODEL_PREFIX",
    "PIVOT_LANGUAGE",
]
