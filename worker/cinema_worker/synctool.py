"""Calibration CLI for the subtitle sync metric (T12, design L36).

    python -m cinema_worker.synctool analyse <video> <srt> [--json]
    python -m cinema_worker.synctool shift   <in.srt> <out.srt> <seconds>
    python -m cinema_worker.synctool stretch <in.srt> <out.srt> <factor>
    python -m cinema_worker.synctool sync    <video> <srt> <out.srt> \
        --method alass|ffsubsync|auto [--split-penalty 0..1000]

Machine-readable JSON goes to **stdout** (so it can be piped into `jq`), human
lines go to **stderr**, and anything that fails exits non-zero with a message.
`analyse` and `sync` need `ffmpeg` (and `webrtcvad`); `sync` also needs the
tool it is asked for, exactly like the worker.

Why it exists: the accept rule (`f1 >= SUBTITLE_MIN_SCORE`, `|lag| <= 0.5 s`)
has to be calibrated on the real library. Typical session, on the host:

    docker compose run --rm --entrypoint python worker \
      -m cinema_worker.synctool analyse \\
      "/library/media/movies/Blade Runner (1982) [tmdbid-78]/Blade Runner (1982).es.srt"

then the same file shifted by ±4.5 s and stretched 25→23.976 to see what the
score looks like when it should be rejected, and `sync` to see what alass and
ffsubsync recover.

`STATE_DIR` (default `/state`) is used for the speech-timeline cache, so the
first `analyse` decodes the film and the following calls are instant. Pass
`--state-dir ""` (or an unwritable path) to skip the cache.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence, TextIO

from .scoring import (
    DEFAULT_FRAME_MS,
    DEFAULT_MAX_ABS_LAG_S,
    DEFAULT_MAX_LAG_S,
    DEFAULT_MIN_SCORE,
    accept,
    analyse,
    parse_srt_cues,
)
from .state import SUBTITLE_FILE_MODE, atomic_write_text
from .subtitle_text import decode_subtitle
from .syncers import (
    DEFAULT_ALASS_SPLIT_PENALTY,
    DEFAULT_TIMEOUT_SECONDS,
    MAX_SPLIT_PENALTY,
    MIN_SPLIT_PENALTY,
    SyncError,
    SyncUnavailable,
    read_synced_subtitle,
    run_alass,
    run_ffsubsync,
    shift_srt,
    stretch_srt,
)
from .vad import DEFAULT_AGGRESSIVENESS, VadError, speech_timeline

#: Default cache location: the same volume the worker uses.
DEFAULT_STATE_DIR = Path("/state")
#: Method names accepted by `sync --method`.
METHODS = ("alass", "ffsubsync", "auto")
#: Exit codes: 0 ok, 1 runtime failure (argparse uses 2 for usage errors).
EXIT_OK = 0
EXIT_FAILURE = 1

SpeechProvider = Callable[[Path], Any]
Runner = Callable[..., Any]


def build_parser() -> argparse.ArgumentParser:
    """The command line surface; every command prints JSON on stdout."""
    parser = argparse.ArgumentParser(
        prog="python -m cinema_worker.synctool",
        description=(
            "Measure and fix subtitle timing against a film's speech (T12). "
            "JSON on stdout, human logs on stderr."
        ),
    )
    sub = parser.add_subparsers(dest="command", required=True)

    def common(target: argparse.ArgumentParser) -> None:
        target.add_argument(
            "--json",
            action="store_true",
            help="print only the JSON document (no human summary on stderr)",
        )
        target.add_argument(
            "--state-dir",
            default=os.environ.get("STATE_DIR", str(DEFAULT_STATE_DIR)),
            help=f"speech timeline cache (default: $STATE_DIR or {DEFAULT_STATE_DIR})",
        )
        target.add_argument(
            "--aggressiveness",
            type=int,
            default=DEFAULT_AGGRESSIVENESS,
            help="webrtcvad aggressiveness 0-3 (default: %(default)s)",
        )

    analyse_parser = sub.add_parser("analyse", help="print the sync metrics of one SRT")
    analyse_parser.add_argument("video")
    analyse_parser.add_argument("srt")
    common(analyse_parser)
    analyse_parser.add_argument(
        "--min-score", type=float, default=DEFAULT_MIN_SCORE,
        help="f1 threshold used for the verdict (default: %(default)s)",
    )
    analyse_parser.add_argument(
        "--max-lag", type=float, default=DEFAULT_MAX_ABS_LAG_S,
        help="accepted |lag| in seconds (default: %(default)s)",
    )
    analyse_parser.add_argument(
        "--max-lag-search", type=float, default=DEFAULT_MAX_LAG_S,
        help="cross-correlation window in seconds (default: %(default)s)",
    )

    shift_parser = sub.add_parser("shift", help="move every cue by N seconds")
    shift_parser.add_argument("source")
    shift_parser.add_argument("target")
    shift_parser.add_argument("seconds", type=float)

    stretch_parser = sub.add_parser(
        "stretch", help="scale every timestamp (e.g. 25/23.976)"
    )
    stretch_parser.add_argument("source")
    stretch_parser.add_argument("target")
    stretch_parser.add_argument("factor", type=_factor)

    sync_parser = sub.add_parser("sync", help="alass/ffsubsync a subtitle, with metrics")
    sync_parser.add_argument("video")
    sync_parser.add_argument("srt")
    sync_parser.add_argument("target")
    common(sync_parser)
    sync_parser.add_argument(
        "--method", choices=METHODS, default="auto", help="default: %(default)s"
    )
    sync_parser.add_argument(
        "--min-score", type=float, default=DEFAULT_MIN_SCORE,
        help="f1 threshold used for the verdict (default: %(default)s)",
    )
    sync_parser.add_argument(
        "--timeout", type=float, default=DEFAULT_TIMEOUT_SECONDS,
        help="seconds per tool (default: %(default)s)",
    )
    sync_parser.add_argument(
        "--split-penalty", type=_split_penalty, default=DEFAULT_ALASS_SPLIT_PENALTY,
        help=(
            "alass --split-penalty, 0-1000 (default: %(default)s; alass's own "
            "default moved cues on a real film, L38)"
        ),
    )
    return parser


def _split_penalty(text: str) -> float:
    """`30` → `30.0`, refusing values outside what alass accepts (0–1000)."""
    try:
        value = float(text.strip())
    except (TypeError, ValueError):
        raise argparse.ArgumentTypeError(f"not a split penalty: {text!r}")
    if not MIN_SPLIT_PENALTY <= value <= MAX_SPLIT_PENALTY:
        raise argparse.ArgumentTypeError(
            f"the split penalty must be {MIN_SPLIT_PENALTY:g}-{MAX_SPLIT_PENALTY:g}"
        )
    return value


def _factor(text: str) -> float:
    """`1.0427` or `25/23.976` → the factor."""
    raw = text.strip()
    try:
        if "/" in raw:
            top, bottom = raw.split("/", 1)
            value = float(top) / float(bottom)
        else:
            value = float(raw)
    except (TypeError, ValueError, ZeroDivisionError):
        raise argparse.ArgumentTypeError(f"not a factor: {text!r}")
    if not value > 0:
        raise argparse.ArgumentTypeError("the factor must be positive")
    return value


def main(
    argv: Sequence[str] | None = None,
    *,
    speech: SpeechProvider | None = None,
    runner: Runner | None = None,
    out: TextIO | None = None,
    err: TextIO | None = None,
    state_dir: str | Path | None = None,
) -> int:
    """Run one command; every observable effect goes through stdout/stderr."""
    parser = build_parser()
    args = parser.parse_args(list(sys.argv[1:] if argv is None else argv))
    out = out or sys.stdout
    err = err or sys.stderr

    log = _logger(err)
    try:
        if args.command == "analyse":
            return _analyse(args, speech=speech, out=out, err=err, log=log)
        if args.command == "sync":
            return _sync(
                args, speech=speech, runner=runner, out=out, err=err, log=log
            )
        if args.command == "shift":
            return _shift(args, out=out, err=err, log=log)
        return _stretch(args, out=out, err=err, log=log)
    except (VadError, SyncError, OSError, ValueError) as exc:
        print(f"error: {exc}", file=err)
        return EXIT_FAILURE


def _logger(err: TextIO) -> logging.Logger:
    """Human lines on stderr; the JSON document owns stdout."""
    logger = logging.getLogger("cinema_worker.synctool")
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


def _speech_provider(
    speech: SpeechProvider | None,
    *,
    state_dir: str | Path | None,
    aggressiveness: int,
) -> SpeechProvider:
    if speech is not None:
        return speech
    state = _usable_state_dir(state_dir)

    def provider(video: Path):
        return speech_timeline(
            video, state=state, aggressiveness=int(aggressiveness)
        )

    return provider


def _usable_state_dir(value: str | Path | None) -> Path | None:
    """The cache dir when it can be used, else `None` (no cache, no crash)."""
    if value in (None, ""):
        return None
    target = Path(value)
    try:
        (target / "vad").mkdir(parents=True, exist_ok=True)
    except OSError:
        return None
    return target


def _metrics(
    text: str,
    timeline: Any,
    *,
    frame_ms: int = DEFAULT_FRAME_MS,
    max_lag_s: float = DEFAULT_MAX_LAG_S,
) -> dict[str, float]:
    cues = parse_srt_cues(text)
    if not cues:
        raise ValueError("the subtitle has no cues to analyse")
    return analyse(cues, timeline, frame_ms=frame_ms, max_lag_s=max_lag_s)


def _analyse(
    args: argparse.Namespace,
    *,
    speech: SpeechProvider | None,
    out: TextIO,
    err: TextIO,
    log: logging.Logger,
) -> int:
    video = _require_file(args.video, "video")
    subtitle = _require_file(args.srt, "subtitle")
    text = decode_subtitle(subtitle.read_bytes())
    if not parse_srt_cues(text):
        raise ValueError(f"{subtitle} has no cues to analyse")

    provider = _speech_provider(
        speech, state_dir=args.state_dir, aggressiveness=args.aggressiveness
    )
    metrics = _metrics(text, provider(video), max_lag_s=args.max_lag_search)
    accepted = accept(metrics, min_score=args.min_score, max_abs_lag=args.max_lag)
    payload = {
        "video": str(video),
        "srt": str(subtitle),
        "metrics": metrics,
        "accepted": accepted,
        "min_score": float(args.min_score),
        "max_abs_lag_s": float(args.max_lag),
    }
    _print_json(payload, out)
    if not args.json:
        print(
            f"f1={metrics['f1']:.3f} overlap={metrics['overlap']:.3f} "
            f"coverage={metrics['coverage']:.3f} lag={metrics['best_lag_s']:+.3f}s "
            f"peak_ratio={metrics['peak_ratio']:.2f} cues={int(metrics['cue_count'])} "
            f"speech_ratio={metrics['speech_ratio']:.3f} → "
            f"{'accepted' if accepted else 'rejected'}",
            file=err,
        )
    log.debug("analysis done")
    return EXIT_OK


def _shift(
    args: argparse.Namespace, *, out: TextIO, err: TextIO, log: logging.Logger
) -> int:
    source = _require_file(args.source, "subtitle")
    text = decode_subtitle(source.read_bytes())
    shifted = shift_srt(text, args.seconds)
    target = Path(args.target)
    atomic_write_text(target, shifted, mode=SUBTITLE_FILE_MODE)
    cues = parse_srt_cues(shifted)
    _print_json(
        {
            "in": str(source),
            "out": str(target),
            "seconds": float(args.seconds),
            "cues": len(cues),
            "last_cue_s": cues[-1][1] if cues else 0.0,
        },
        out,
    )
    log.info(
        "shifted %d cue(s) by %+.3fs → %s", len(cues), float(args.seconds), target
    )
    return EXIT_OK


def _stretch(
    args: argparse.Namespace, *, out: TextIO, err: TextIO, log: logging.Logger
) -> int:
    source = _require_file(args.source, "subtitle")
    text = decode_subtitle(source.read_bytes())
    stretched = stretch_srt(text, args.factor)
    target = Path(args.target)
    atomic_write_text(target, stretched, mode=SUBTITLE_FILE_MODE)
    cues = parse_srt_cues(stretched)
    _print_json(
        {
            "in": str(source),
            "out": str(target),
            "factor": float(args.factor),
            "cues": len(cues),
            "last_cue_s": cues[-1][1] if cues else 0.0,
        },
        out,
    )
    log.info(
        "stretched %d cue(s) by %s → %s", len(cues), f"{args.factor:.6f}", target
    )
    return EXIT_OK


def _sync(
    args: argparse.Namespace,
    *,
    speech: SpeechProvider | None,
    runner: Runner | None,
    out: TextIO,
    err: TextIO,
    log: logging.Logger,
) -> int:
    video = _require_file(args.video, "video")
    subtitle = _require_file(args.srt, "subtitle")
    text = decode_subtitle(subtitle.read_bytes())
    if not parse_srt_cues(text):
        raise ValueError(f"{subtitle} has no cues to analyse")

    provider = _speech_provider(
        speech, state_dir=args.state_dir, aggressiveness=args.aggressiveness
    )
    timeline = provider(video)
    before = _metrics(text, timeline)

    synced, method = _run_method(
        args.method,
        video,
        text,
        runner=runner,
        timeout=float(args.timeout),
        split_penalty=float(args.split_penalty),
        err=err,
    )
    after = _metrics(synced, timeline)
    target = Path(args.target)
    atomic_write_text(target, synced, mode=SUBTITLE_FILE_MODE)

    payload = {
        "video": str(video),
        "srt": str(subtitle),
        "out": str(target),
        "method": method,
        "before": before,
        "after": after,
        "accepted": accept(
            after, min_score=args.min_score, max_abs_lag=DEFAULT_MAX_ABS_LAG_S
        ),
        "min_score": float(args.min_score),
    }
    _print_json(payload, out)
    if not args.json:
        print(
            f"{method}: f1 {before['f1']:.3f} → {after['f1']:.3f}, lag "
            f"{before['best_lag_s']:+.3f}s → {after['best_lag_s']:+.3f}s → {target}",
            file=err,
        )
    log.info("wrote %s", target)
    return EXIT_OK


def _run_method(
    method: str,
    video: Path,
    text: str,
    *,
    runner: Runner | None,
    timeout: float,
    split_penalty: float = DEFAULT_ALASS_SPLIT_PENALTY,
    err: TextIO,
) -> tuple[str, str]:
    """Sync with the requested method; `auto` tries alass then ffsubsync."""
    methods = ("alass", "ffsubsync") if method == "auto" else (method,)
    errors: list[str] = []
    with tempfile.TemporaryDirectory(prefix="cinema-synctool-") as directory:
        work = Path(directory)
        srt_in = work / "input.srt"
        atomic_write_text(srt_in, text, mode=SUBTITLE_FILE_MODE)
        for name in methods:
            srt_out = work / f"{name}.srt"
            execute = run_alass if name == "alass" else run_ffsubsync
            extra = {"split_penalty": split_penalty} if name == "alass" else {}
            try:
                execute(
                    video, srt_in, srt_out, runner=runner, timeout=timeout, **extra
                )
            except SyncUnavailable as exc:
                errors.append(f"{name}: {exc}")
                print(f"{name} is not available: {exc}", file=err)
                continue
            except SyncError as exc:
                errors.append(f"{name}: {exc}")
                print(f"{name} failed: {exc}", file=err)
                continue
            return read_synced_subtitle(name, srt_out), name
    raise SyncError("; ".join(errors) or "no sync method available")


if __name__ == "__main__":  # pragma: no cover - process entry point
    raise SystemExit(main())
