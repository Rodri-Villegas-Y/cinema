"""Build smoke test: the converted models really translate (T13, design L40).

`docker compose build worker` runs this, so a model that converts but does not
load (or decodes garbage) fails the build instead of a live subtitle job.

    python -m cinema_worker.translation.smoke [--models-dir DIR]

Every pair present in the models directory is loaded and asked for one sentence.
Pairs with a known expectation must produce it (`en-es` → "Hola"); any other
pair only has to produce non-empty output that is not just the source text.
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path
from typing import Sequence

from .local import DEFAULT_MODELS_DIR, LocalTranslator, available_pairs

#: One sentence every model can translate, and what `en-es` must answer.
PROBE_SENTENCE = "Hello, how are you?"
EXPECTATIONS = {"en-es": "hola"}


def check_pair(models_dir: Path, pair: str, *, threads: int = 2) -> tuple[bool, str]:
    """Load `pair`'s model and translate the probe sentence once."""
    source, _, target = pair.partition("-")
    translator = LocalTranslator(models_dir=models_dir, threads=threads)
    started = time.monotonic()
    try:
        output = translator.translate([PROBE_SENTENCE], source, target)[0]
    except Exception as exc:  # noqa: BLE001 - the build must report, not crash
        return False, f"{type(exc).__name__}: {exc}"
    finally:
        translator.close()
    elapsed = time.monotonic() - started

    expected = EXPECTATIONS.get(pair)
    if expected is not None:
        ok = expected.lower() in (output or "").lower()
    else:
        ok = bool((output or "").strip()) and output.strip() != PROBE_SENTENCE
    return ok, f"{PROBE_SENTENCE!r} -> {output!r} ({elapsed:.2f}s)"


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m cinema_worker.translation.smoke",
        description="Load every local model and translate one sentence (T13).",
    )
    parser.add_argument(
        "--models-dir",
        default=str(DEFAULT_MODELS_DIR),
        help="directory with opus-mt-<src>-<tgt> models (default: %(default)s)",
    )
    parser.add_argument(
        "--threads", type=int, default=2, help="CTranslate2 threads (default: %(default)s)"
    )
    args = parser.parse_args(list(sys.argv[1:] if argv is None else argv))

    models_dir = Path(args.models_dir)
    pairs = available_pairs(models_dir)
    if not pairs:
        print(f"error: no translation models under {models_dir}", file=sys.stderr)
        return 1

    failures = 0
    for pair in pairs:
        ok, detail = check_pair(models_dir, pair, threads=args.threads)
        print(f"{'ok  ' if ok else 'FAIL'} {pair}: {detail}", flush=True)
        failures += 0 if ok else 1
    if failures:
        print(f"error: {failures} of {len(pairs)} model(s) failed", file=sys.stderr)
        return 1
    print(f"all {len(pairs)} local translation model(s) work", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
