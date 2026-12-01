"""Worker entry point: `python -m cinema_worker`.

The loop is deliberately boring:

    claim → (idle: sleep `WORKER_POLL_SECONDS`) → run stages → post result

Transient problems (backend not up yet, token file not created yet, a `401`
after the backend rotated the token) back off exponentially up to 60 s and
keep going. A job that fails is reported as `failed` and the loop continues.
`SIGTERM`/`SIGINT` finish the job in flight and exit `0`.
"""

from __future__ import annotations

import logging
import signal
import sys
import threading
from typing import Any, Mapping, Sequence

from . import __version__
from .client import WorkerClient, WorkerClientError
from .config import Config, load_config
from .generate_stage import GenerateStage
from .opensubtitles import OpensubtitlesClient
from .opensubtitles_stage import OpensubtitlesStage
from .pipeline import JobResult, Pipeline
from .sidecar import SidecarStage
from .state import StateStore
from .sync_validator import SyncValidator
from .transcribe import Transcriber, resolve_capability
from .translation.base import TranslationUnavailable
from .translation.factory import build_translator
from .translation.stage import TranslationStage

#: First retry delay after a transient failure, doubling up to the cap.
DEFAULT_BACKOFF_INITIAL = 1.0
#: Never wait longer than this between attempts.
DEFAULT_BACKOFF_MAX = 60.0

LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"


def configure_logging(level: int = logging.INFO) -> None:
    """Structured, line-oriented logs on stdout (Docker collects them)."""
    logging.basicConfig(
        stream=sys.stdout,
        level=level,
        format=LOG_FORMAT,
        datefmt="%Y-%m-%dT%H:%M:%S%z",
    )


def build_transcriber(config: Config, *, logger: logging.Logger | None = None) -> Transcriber:
    """The faster-whisper engine, device/model resolved from `config` (L43).

    Capability resolution is pure and never touches the model on disk: the
    model is downloaded and loaded lazily by the first `transcribe` call.
    """
    log = logger or logging.getLogger("cinema_worker")
    capability = resolve_capability(
        config.transcription_device, config.transcription_model
    )
    return Transcriber(
        model=capability.model,
        device=capability.device,
        compute_type=capability.compute_type,
        models_dir=config.transcription_models_dir,
        language=config.transcription_language,
        logger=log.getChild("transcribe") if hasattr(log, "getChild") else log,
    )


def build_pipeline(config: Config, client: WorkerClient) -> Pipeline:
    """The default stage list: local sidecars, then OpenSubtitles (T11/T12).

    The OpenSubtitles stage is only registered when the api key, the username
    and the password are all set; otherwise one log line says why it is off.

    With `SUBTITLE_SYNC=off` the stage gets no verdict provider and no
    candidate budget: that is exactly the T11 behaviour. With `auto` (the
    default) every non-hash candidate is scored against the film's speech and
    synced with alass/ffsubsync before it is delivered (L36).

    The `translate` stage (T13, L40) is last: it turns a track an earlier stage
    left behind into a wanted language that is still missing. It is registered
    unless `TRANSLATION_ENGINE=off`, and a misconfigured chat engine disables it
    with one warning instead of failing the worker.

    The `generate` stage (T14, L43) is the last resort after translate: it
    transcribes the film with faster-whisper and translates the result with the
    same translation engine. It is registered unless `TRANSCRIPTION=off`; on a
    CUDA worker it yields the GPU to Jellyfin's transcoder via
    `client.transcode_active()`.
    """
    log = logging.getLogger("cinema_worker")
    stages: list[Any] = [
        SidecarStage(config.library_dir, config.languages, reporter=client.progress)
    ]

    if config.opensubtitles_configured:
        log.info(
            "opensubtitles source enabled (base_url=%s, state_dir=%s)",
            config.opensubtitles_base_url,
            config.state_dir,
        )
        verdict_provider = None
        max_candidates = None
        if config.sync_enabled:
            verdict_provider = SyncValidator(
                state_dir=config.state_dir,
                min_score=config.subtitle_min_score,
                timeout=config.subtitle_sync_timeout_seconds,
                aggressiveness=config.vad_aggressiveness,
                split_penalty=config.alass_split_penalty,
                max_moved_fraction=config.subtitle_max_moved_fraction,
                work_dir=config.state_dir / "sync-tmp",
            )
            max_candidates = config.subtitle_max_candidates
            log.info(
                "subtitle sync enabled (min_score=%s, max_candidates=%s, "
                "timeout=%ss, vad_aggressiveness=%s, alass_split_penalty=%s, "
                "max_moved_fraction=%s)",
                config.subtitle_min_score,
                config.subtitle_max_candidates,
                config.subtitle_sync_timeout_seconds,
                config.vad_aggressiveness,
                config.alass_split_penalty,
                config.subtitle_max_moved_fraction,
            )
        else:
            log.info(
                "subtitle sync is off (SUBTITLE_SYNC=off): downloaded subtitles "
                "are only checked for looking like an SRT"
            )
        stages.append(
            OpensubtitlesStage(
                OpensubtitlesClient(config, state=StateStore(config.state_dir)),
                library_dir=config.library_dir,
                languages=config.languages,
                verdict_provider=verdict_provider,
                max_candidates=max_candidates,
                reporter=client.progress,
            )
        )
    else:
        log.info(
            "opensubtitles source is disabled: set OPENSUBTITLES_API_KEY, "
            "OPENSUBTITLES_USERNAME and OPENSUBTITLES_PASSWORD to enable it"
        )

    translator = None
    if config.translation_enabled:
        try:
            translator = build_translator(config, logger=log)
        except TranslationUnavailable as exc:
            log.warning(
                "translate stage disabled: %s (engine=%s)",
                exc,
                config.translation_engine,
            )
        if translator is not None:
            log.info(
                "translate stage enabled (engine=%s, model=%s, batch_size=%s, "
                "threads=%s, max_seconds=%s, models_dir=%s)",
                config.translation_engine,
                config.translation_model or "engine default",
                config.translation_batch_size or "engine default",
                config.translation_threads,
                config.translation_max_seconds,
                config.translation_models_dir,
            )
            stages.append(
                TranslationStage(
                    translator,
                    library_dir=config.library_dir,
                    languages=config.languages,
                    max_seconds=config.translation_max_seconds,
                    batch_size=config.translation_batch_size or None,
                    reporter=client.progress,
                )
            )
    else:
        log.info("translate stage is off (TRANSLATION_ENGINE=off)")

    if config.generation_enabled:
        transcriber = build_transcriber(config, logger=log)
        # T15 (L45): report the resolved transcription device once so the
        # capability service can show it in settings. Fail-open.
        report_device = getattr(client, "report_device", None)
        if callable(report_device):
            try:
                report_device(transcriber.device)
            except Exception as exc:  # a report failure must not stop the worker
                log.warning("cannot report the transcription device: %s", exc)
        yield_enabled = config.transcription_yield == "wait"
        stages.append(
            GenerateStage(
                transcriber,
                translator,
                library_dir=config.library_dir,
                languages=config.languages,
                transcode_active=getattr(client, "transcode_active", None),
                yield_enabled=yield_enabled,
                max_seconds=config.transcription_max_seconds,
                batch_size=config.translation_batch_size or None,
                reporter=client.progress,
            )
        )
        log.info(
            "generate stage enabled (device=%s, model=%s, compute_type=%s, "
            "language=%s, yield=%s, max_seconds=%s, models_dir=%s)",
            transcriber.device,
            transcriber.model_name,
            transcriber.compute_type,
            transcriber.language,
            "wait" if yield_enabled else "off",
            config.transcription_max_seconds,
            config.transcription_models_dir,
        )
    else:
        log.info("generate stage is off (TRANSCRIPTION=off)")

    return Pipeline(
        stages,
        languages=config.languages,
        reporter=client.progress,
    )


def install_signal_handlers(stop: threading.Event) -> None:
    """First SIGTERM/SIGINT stops the loop; the job in flight still finishes."""

    def handler(signum, _frame):
        logging.getLogger("cinema_worker").info(
            "received signal=%s, finishing the current job then exiting", signum
        )
        stop.set()

    for name in ("SIGTERM", "SIGINT"):
        signum = getattr(signal, name, None)
        if signum is None:
            continue
        try:
            signal.signal(signum, handler)
        except (ValueError, OSError):  # not the main thread (tests)
            logging.getLogger("cinema_worker").debug(
                "cannot install handler for %s in this thread", name
            )


def run_loop(
    config: Config,
    stop: threading.Event,
    *,
    client: WorkerClient | None = None,
    pipeline: Pipeline | None = None,
    backoff_initial: float = DEFAULT_BACKOFF_INITIAL,
    backoff_max: float = DEFAULT_BACKOFF_MAX,
    logger: logging.Logger | None = None,
) -> None:
    """Poll for jobs until `stop` is set. Never raises for a worker error."""
    log = logger or logging.getLogger("cinema_worker")
    client = client or WorkerClient(config, logger=log)
    pipeline = pipeline or build_pipeline(config, client)

    backoff = backoff_initial
    while not stop.is_set():
        try:
            job = client.claim()
        except WorkerClientError as exc:
            log.warning("cannot claim a subtitle job (%s): %s", type(exc).__name__, exc)
            if stop.wait(backoff):
                break
            backoff = min(backoff * 2, backoff_max)
            continue

        if backoff != backoff_initial:
            backoff = backoff_initial

        if job is None:
            # Idle: nothing to do, wait for the next poll.
            if stop.wait(config.poll_seconds):
                break
            continue

        _process_job(job, client=client, pipeline=pipeline, logger=log)

    log.info("subtitle worker stopped")


def _process_job(
    job: Mapping[str, Any],
    *,
    client: WorkerClient,
    pipeline: Pipeline,
    logger: logging.Logger,
) -> None:
    """Run one job and report its result, whatever happens inside."""
    item_id = job.get("itemId")
    logger.info(
        "claimed job item_id=%s title=%r file_path=%r languages=%s",
        item_id,
        job.get("title"),
        job.get("filePath"),
        job.get("languages"),
    )

    try:
        outcome = pipeline.run(job)
    except Exception as exc:  # pragma: no cover - pipeline catches stage errors
        logger.exception("unexpected pipeline error for item_id=%s", item_id)
        outcome = JobResult("failed", (), f"unexpected error: {exc}")

    logger.info(
        "job finished item_id=%s state=%s tracks=%d retry_after=%s detail=%r",
        item_id,
        outcome.state,
        len(outcome.tracks),
        outcome.retry_after_seconds,
        outcome.detail,
    )
    if not isinstance(item_id, int):
        logger.error("job has no usable itemId: %r", job)
        return

    try:
        client.result(
            item_id,
            state=outcome.state,
            tracks=[track.to_payload() for track in outcome.tracks],
            error=outcome.error,
            detail=outcome.detail,
            retry_after_seconds=outcome.retry_after_seconds,
        )
    except WorkerClientError as exc:
        # The backend recycles a claim that is older than 30 minutes, so a
        # lost result is retried later rather than crashing the worker.
        logger.error("cannot report result for item_id=%s: %s", item_id, exc)


def main(argv: Sequence[str] | None = None) -> int:
    configure_logging()
    log = logging.getLogger("cinema_worker")
    config = load_config()

    stop = threading.Event()
    install_signal_handlers(stop)

    log.info(
        "subtitle worker starting version=%s backend_url=%s library_dir=%s "
        "state_dir=%s opensubtitles=%s languages=%s poll_seconds=%s "
        "token_source=%s sync=%s translation=%s transcription=%s",
        __version__,
        config.backend_url,
        config.library_dir,
        config.state_dir,
        "enabled" if config.opensubtitles_configured else "disabled",
        ",".join(config.languages),
        config.poll_seconds,
        config.token_source,
        config.subtitle_sync,
        config.translation_engine,
        config.transcription,
    )

    run_loop(config, stop, logger=log)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
