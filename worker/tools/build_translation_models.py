"""Convert Helsinki-NLP OPUS-MT models to CTranslate2 int8 (T13, design L40).

Runs in a throwaway Docker build stage with torch + transformers installed (see
`requirements-translation-build.txt`), once per pair in the `TRANSLATION_PAIRS`
build arg, and leaves this layout behind for the final image:

    /opt/models/opus-mt-en-es/
        model.bin        int8 CTranslate2 weights
        source.spm       sentencepiece model of the source side
        target.spm       sentencepiece model of the target side
        shared_vocabulary.json … (whatever the converter writes)
        meta.json        pair, source repo + revision, license, converter version

Why convert at build time: the pre-converted community repo for en-es
(`gaudi/opus-mt-en-es-ctranslate2`) has no `model.bin`, and a job must not spend
minutes converting on the user's CPU.

Why OPUS-MT: pair-specific Marian models, ~150 MB per pair int8, **Apache-2.0**.
NLLB-200 is CC-BY-NC-4.0 and cannot be the default of an AGPL repository.

Adding a pair at build time:

    docker compose build --build-arg TRANSLATION_PAIRS="en-es ko-en" worker

`TRANSLATION_PAIRS` accepts spaces or commas. Known repositories are pinned to a
commit hash (`PINNED_REVISIONS`) so a moved branch cannot silently change the
image; an unknown pair builds from the default branch and prints a warning.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Callable, Iterable, Sequence

#: Where the models come from.
REPOSITORY_TEMPLATE = "Helsinki-NLP/opus-mt-{pair}"
#: Directory name the worker discovers (`cinema_worker.translation.local`).
DIRECTORY_TEMPLATE = "opus-mt-{pair}"
#: Every OPUS-MT model on the Hub is Apache-2.0.
LICENSE = "Apache-2.0"
#: The command the conversion is run with.
CONVERTER = "ct2-transformers-converter"
#: Files the converter does not copy, but the runtime needs next to model.bin.
TOKENIZER_FILES = ("source.spm", "target.spm")
#: Commit hashes resolved on the Hugging Face Hub (verified against the API).
PINNED_REVISIONS = {
    "Helsinki-NLP/opus-mt-en-es": "5bc4493d463cf000c1f0b50f8d56886a392ed4ab",
    "Helsinki-NLP/opus-mt-es-en": "c96e2c5399ebfae4fc43d9669556b9afa74bb69d",
    "Helsinki-NLP/opus-mt-en-fr": "dd7f6540a7a48a7f4db59e5c0b9c42c8eea67f18",
    "Helsinki-NLP/opus-mt-fr-en": "c4aed37b318c763fd177aa449b44e3b783cc6c02",
    "Helsinki-NLP/opus-mt-en-de": "6183067f769a302e3861815543b9f312c71b0ca4",
    "Helsinki-NLP/opus-mt-de-en": "1a922f3b32a8e809e17a47d4b32142d8105924e5",
    "Helsinki-NLP/opus-mt-en-it": "be5a254d936f1a8c8da080406ca582a6615e6658",
    "Helsinki-NLP/opus-mt-it-en": "42556a0848fc726f4d27399f20b19ff6f01afe11",
    "Helsinki-NLP/opus-mt-en-ru": "bb09c99d180016eac6819df3dae68edb1690fdee",
    "Helsinki-NLP/opus-mt-ru-en": "fbd6dc73284f95536648512cc21d57f19191961a",
    "Helsinki-NLP/opus-mt-en-zh": "408d9bc410a388e1d9aef112a2daba955b945255",
    "Helsinki-NLP/opus-mt-zh-en": "cf109095479db38d6df799875e34039d4938aaa6",
    "Helsinki-NLP/opus-mt-ko-en": "e42d1f41b66194e6d10512f8a27bebc1f4f5097e",
    "Helsinki-NLP/opus-mt-ja-en": "0770961a39ba6bd66305b149c3f4110bcafca2e6",
}

Runner = Callable[..., object]
Log = Callable[[str], None]


def parse_pairs(value: str) -> list[str]:
    """`"en-es ko-en,ja-en"` → `["en-es", "ko-en", "ja-en"]` (deduped, ordered)."""
    pairs: list[str] = []
    for item in (value or "").replace(",", " ").split():
        pair = item.strip().lower()
        if not pair:
            continue
        source, separator, target = pair.partition("-")
        if not separator or not source or not target or source == target:
            raise ValueError(f"not a language pair: {item!r} (expected <src>-<tgt>)")
        if pair not in pairs:
            pairs.append(pair)
    return pairs


def repository_for(pair: str) -> str:
    """`en-es` → `Helsinki-NLP/opus-mt-en-es`."""
    return REPOSITORY_TEMPLATE.format(pair=pair)


def revision_for(repository: str) -> str | None:
    """The pinned commit hash, or `None` for a pair nobody has pinned yet."""
    return PINNED_REVISIONS.get(repository)


def converter_version() -> str:
    """The CTranslate2 version that produced the model (`meta.json`)."""
    try:
        import ctranslate2
    except ImportError:  # pragma: no cover - the build stage always has it
        return "unknown"
    return getattr(ctranslate2, "__version__", "unknown")


def convert(
    pair: str,
    output_dir: str | Path,
    *,
    runner: Runner | None = None,
    downloader: Callable[..., str] | None = None,
    log: Log | None = None,
) -> Path:
    """Convert one pair into `<output_dir>/opus-mt-<pair>` and describe it."""
    emit = log or (lambda message: print(message, flush=True))
    execute = runner or subprocess.run
    target = Path(output_dir) / DIRECTORY_TEMPLATE.format(pair=pair)
    repository = repository_for(pair)
    revision = revision_for(repository)
    if revision is None:
        emit(
            f"warning: {repository} has no pinned revision; building from the "
            "default branch (the image may not be reproducible)"
        )

    target.mkdir(parents=True, exist_ok=True)
    argv = [
        CONVERTER,
        "--model",
        repository,
        "--quantization",
        "int8",
        "--output_dir",
        str(target),
        "--force",
    ]
    if revision:
        argv.extend(["--revision", revision])
    emit(f"converting {pair}: {' '.join(argv)}")
    execute(argv, check=True)

    download = downloader or _snapshot_download
    for name in TOKENIZER_FILES:
        download(
            repository,
            revision=revision,
            allow_patterns=[name],
            local_dir=str(target),
        )
        if not (target / name).is_file():
            raise SystemExit(f"{name} is missing from {repository}")
    if not (target / "model.bin").is_file():
        raise SystemExit(f"the conversion of {pair} produced no model.bin")

    metadata = {
        "pair": pair,
        "source": pair.partition("-")[0],
        "target": pair.partition("-")[2],
        "repository": repository,
        "revision": revision or "default branch",
        "license": LICENSE,
        "converter": CONVERTER,
        "converter_version": converter_version(),
        "quantization": "int8",
    }
    (target / "meta.json").write_text(
        json.dumps(metadata, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    size = sum(path.stat().st_size for path in target.iterdir() if path.is_file())
    emit(f"built {target} ({size / 1_000_000:.0f} MB, revision {metadata['revision']})")
    return target


def _snapshot_download(*args, **kwargs) -> str:  # pragma: no cover - build only
    """`huggingface_hub.snapshot_download`, imported only in the build stage."""
    from huggingface_hub import snapshot_download

    return snapshot_download(*args, **kwargs)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="build_translation_models.py",
        description="Convert OPUS-MT models to CTranslate2 int8 (T13).",
    )
    parser.add_argument(
        "--pairs",
        default="en-es",
        help="space/comma separated language pairs to build (default: en-es)",
    )
    parser.add_argument(
        "--output", default="/opt/models", help="output directory (default: /opt/models)"
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(list(sys.argv[1:] if argv is None else argv))
    pairs = parse_pairs(args.pairs)
    if not pairs:
        print("error: TRANSLATION_PAIRS is empty", file=sys.stderr)
        return 1
    print(f"building {len(pairs)} translation pair(s): {', '.join(pairs)}", flush=True)
    for pair in pairs:
        convert(pair, args.output)
    print("translation models ready:", ", ".join(pairs), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
