"""Translation CLI (T13, design L40).

    python -m cinema_worker.translate_tool translate <in.srt> <out.srt> \
        --from en --to es [--engine local|ollama|openai-compatible] \
        [--batch-size N] [--max-seconds S] [--threads N]
    python -m cinema_worker.translate_tool pairs [--models-dir DIR]

`translate` reads one subtitle, translates it cue by cue — every sentence of a
cue is its own engine item (T13b) — (the same code the
worker runs, so what you measure here is what a job does) and writes the result
atomically. JSON stats go to **stdout** (cues, units, translated, kept_source,
seconds, cues_per_second, engine, model) so they can be piped into `jq`; human
lines go to **stderr**; anything that fails exits non-zero.

`pairs` lists the local `opus-mt-<src>-<tgt>` models the image has, without
loading one (no `ctranslate2` needed).

Typical live check in the worker image:

    docker compose run --rm --entrypoint python worker \\
      -m cinema_worker.translate_tool translate /tmp/in.en.srt /tmp/out.es.srt \\
      --from en --to es

The environment is the worker's (`TRANSLATION_*`, `OLLAMA_BASE_URL`,
`OPENAI_*`, `TRANSLATION_MODELS_DIR`), and every option overrides it.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import logging
import sys
import time
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence, TextIO

from .config import Config, load_config
from .subtitle_text import decode_subtitle
from .state import SUBTITLE_FILE_MODE, atomic_write_text
from .translation.base import TranslationError, TranslationFailed
from .translation.cues import translate_srt
from .translation.factory import (
    LOCAL_ENGINE,
    OLLAMA_ENGINE,
    OPENAI_COMPATIBLE_ENGINE,
    build_translator,
)
from .translation.local import available_pairs

#: Exit codes: 0 ok, 1 runtime failure (argparse uses 2 for usage errors).
EXIT_OK = 0
EXIT_FAILURE = 1
#: Engines the `--engine` option accepts (the CLI is not the place for `off`).
CLI_ENGINES = (LOCAL_ENGINE, OLLAMA_ENGINE, OPENAI_COMPATIBLE_ENGINE)


def build_parser() -> argparse.ArgumentParser:
    """The command line surface; every command prints JSON on stdout."""
    parser = argparse.ArgumentParser(
        prog="python -m cinema_worker.translate_tool",
        description=(
            "Translate a subtitle with the worker's own engine (T13). "
            "JSON stats on stdout, human logs on stderr."
        ),
    )
    sub = parser.add_subparsers(dest="command", required=True)

    translate = sub.add_parser("translate", help="translate one SRT file")
    translate.add_argument("source", help="input subtitle (.srt)")
    translate.add_argument("target", help="output subtitle (.srt)")
    translate.add_argument("--from", dest="src", required=True, help="source language, e.g. en")
    translate.add_argument("--to", dest="tgt", required=True, help="target language, e.g. es")
    translate.add_argument(
        "--engine",
        choices=CLI_ENGINES,
        default=None,
        help="override TRANSLATION_ENGINE (default: $TRANSLATION_ENGINE, else local)",
    )
    translate.add_argument(
        "--batch-size",
        type=int,
        default=None,
        help="cues per engine call (default: TRANSLATION_BATCH_SIZE or the engine default)",
    )
    translate.add_argument(
        "--max-seconds",
        type=float,
        default=None,
        help="give up after this many seconds (default: TRANSLATION_MAX_SECONDS)",
    )
    translate.add_argument(
        "--threads",
        type=int,
        default=None,
        help="CTranslate2 threads for the local engine (0 = automatic)",
    )

    pairs = sub.add_parser("pairs", help="list the local opus-mt models")
    pairs.add_argument(
        "--models-dir",
        default=None,
        help="override TRANSLATION_MODELS_DIR (default: /opt/models)",
    )
    return parser


def main(
    argv: Sequence[str] | None = None,
    *,
    config: Config | None = None,
    translator: Any = None,
    out: TextIO | None = None,
    err: TextIO | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    """Run one command; every observable effect goes through stdout/stderr."""
    parser = build_parser()
    args = parser.parse_args(list(sys.argv[1:] if argv is None else argv))
    out = out or sys.stdout
    err = err or sys.stderr
    log = _logger(err)

    try:
        settings = config or load_config()
        if args.command == "pairs":
            return _pairs(args, settings, out=out, log=log)
        return _translate(
            args,
            settings,
            translator=translator,
            out=out,
            err=err,
            log=log,
            clock=clock,
        )
    except TranslationError as exc:
        print(f"error: {exc}", file=err)
        return EXIT_FAILURE
    except (OSError, ValueError) as exc:
        print(f"error: {exc}", file=err)
        return EXIT_FAILURE


def _logger(err: TextIO) -> logging.Logger:
    """Human lines on stderr; the JSON document owns stdout."""
    logger = logging.getLogger("cinema_worker.translate_tool")
    logger.handlers.clear()
    handler = logging.StreamHandler(err)
    handler.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    return logger


def _print_json(payload: Mapping[str, Any], out: TextIO) -> None:
    print(json.dumps(payload, indent=2, sort_keys=True), file=out)


def _require_file(path: str, what: str) -> Path:
    target = Path(path)
    if not target.is_file():
        raise FileNotFoundError(f"{what} {path} does not exist")
    return target


def _override(config: Config, args: argparse.Namespace) -> Config:
    """Apply the command line over the environment (frozen dataclass)."""
    changes: dict[str, Any] = {}
    if getattr(args, "engine", None):
        changes["translation_engine"] = args.engine
    if getattr(args, "batch_size", None) is not None:
        changes["translation_batch_size"] = max(0, int(args.batch_size))
    if getattr(args, "max_seconds", None) is not None:
        changes["translation_max_seconds"] = float(args.max_seconds)
    if getattr(args, "threads", None) is not None:
        changes["translation_threads"] = max(0, int(args.threads))
    if getattr(args, "models_dir", None):
        changes["translation_models_dir"] = Path(args.models_dir)
    return dataclasses.replace(config, **changes) if changes else config


def _translate(
    args: argparse.Namespace,
    config: Config,
    *,
    translator: Any,
    out: TextIO,
    err: TextIO,
    log: logging.Logger,
    clock: Callable[[], float],
) -> int:
    settings = _override(config, args)
    source = _require_file(args.source, "subtitle")

    engine = translator if translator is not None else build_translator(settings, logger=log)
    if engine is None:
        raise TranslationFailed(
            "translation is off (TRANSLATION_ENGINE=off); nothing to do"
        )

    text = decode_subtitle(source.read_bytes())
    batch_size = settings.translation_batch_size or None
    deadline = (
        clock() + settings.translation_max_seconds
        if settings.translation_max_seconds > 0
        else None
    )
    translated, stats = translate_srt(
        text,
        args.src,
        args.tgt,
        engine,
        batch_size=batch_size,
        deadline=deadline,
        clock=clock,
        logger=log,
    )

    if stats.units > 0 and stats.translated <= 0:
        raise TranslationFailed(
            f"the engine translated none of the {stats.units} sentence(s)"
        )

    target = Path(args.target)
    atomic_write_text(target, translated, mode=SUBTITLE_FILE_MODE)

    payload = dict(stats.to_payload())
    payload.update(
        {
            "in": str(source),
            "out": str(target),
            "from": str(args.src).strip().lower(),
            "to": str(args.tgt).strip().lower(),
        }
    )
    _print_json(payload, out)
    log.info(
        "translated %d cue(s) / %d sentence(s) %s→%s (%d kept as source) "
        "in %.2fs → %s",
        stats.cues,
        stats.units,
        args.src,
        args.tgt,
        stats.kept_source,
        stats.seconds,
        target,
    )
    return EXIT_OK


def _pairs(
    args: argparse.Namespace, config: Config, *, out: TextIO, log: logging.Logger
) -> int:
    settings = _override(config, args)
    models_dir = Path(settings.translation_models_dir)
    pairs = list(available_pairs(models_dir))
    _print_json({"models_dir": str(models_dir), "pairs": pairs}, out)
    log.info("%d local pair(s) under %s", len(pairs), models_dir)
    return EXIT_OK


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
