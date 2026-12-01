# Cinema subtitle worker (Python 3.12).
#
# Stages: `sidecar` (subtitles next to the video), `opensubtitles` (hash-first
# search, quota-aware downloads), `translate` (T13: OPUS-MT on CTranslate2, or a
# chat model), plus the T12 sync/validation toolchain: ffmpeg (audio → 16 kHz
# mono PCM), webrtcvad (speech frames), alass and ffsubsync (align a downloaded
# subtitle to the film).
#
# The unit tests are part of the build: `docker compose build worker` fails when
# they fail, and the tests stay in the image so they can be re-run:
#
#   docker compose run --rm worker python -m unittest discover -s tests -v
#
# The build also smoke-checks every binary it adds (ffmpeg, alass, ffs,
# webrtcvad, numpy, ctranslate2, sentencepiece) AND translates one sentence with
# every converted translation model, so a broken base image, a moved upstream
# release or a model that converts but does not load fails here instead of
# during a live subtitle job.
ARG PYTHON_IMAGE=python:3.12-slim

# --- alass: pinned upstream release binary --------------------------------
# alass has no Debian package and no PyPI project; the release binary is
# statically linked (no libc/libssl coupling), 3 MB, and runs on Debian slim.
# Pin BOTH the version and the sha256: a moved tag must not change the image.
FROM ${PYTHON_IMAGE} AS alass
ARG ALASS_VERSION=2.0.0
ARG ALASS_SHA256=7bd0b9ae7e035d3ba940eacffb21243614df36231d47f21f0b4ce42001ab7fcd
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/alass \
        "https://github.com/kaegi/alass/releases/download/v${ALASS_VERSION}/alass-linux64" \
    && echo "${ALASS_SHA256}  /tmp/alass" | sha256sum -c - \
    && install -m 0755 /tmp/alass /usr/local/bin/alass \
    && /usr/local/bin/alass --version

# --- Python pieces: ffsubsync + webrtcvad-wheels + numpy ------------------
# Everything resolves to a manylinux wheel, so no toolchain is needed; the
# install goes to a prefix that a later stage copies into /usr/local. The
# prefix smoke check needs PYTHONPATH because the scripts look for their own
# package relative to the running interpreter, not to `/install`.
FROM ${PYTHON_IMAGE} AS python-deps
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --prefix=/install -r /tmp/requirements.txt \
    && PYTHONPATH=/install/lib/python3.12/site-packages /install/bin/ffs --version

# --- translation models: converted at build time, torch never ships -------
# torch (CPU) + transformers exist ONLY in this stage: they are needed to read a
# Helsinki-NLP checkpoint and write the int8 CTranslate2 model. `TRANSLATION_PAIRS`
# is a BUILD arg (users add pairs, e.g. "en-es ko-en"), and every pair is written
# to /opt/models/opus-mt-<src>-<tgt> with source.spm/target.spm and meta.json.
FROM ${PYTHON_IMAGE} AS translation-models
ARG TRANSLATION_PAIRS="en-es"
COPY requirements-translation-build.txt /tmp/requirements-translation-build.txt
# torch first, from the CPU-only wheel index (the PyPI Linux wheel brings CUDA).
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu \
        "torch==2.9.1" \
    && pip install --no-cache-dir -r /tmp/requirements-translation-build.txt
COPY tools/build_translation_models.py /tmp/build_translation_models.py
RUN python /tmp/build_translation_models.py \
        --pairs "${TRANSLATION_PAIRS}" --output /opt/models \
    && ls -1 /opt/models

# --- translation runtime: ctranslate2 + sentencepiece only ----------------
# No torch, no transformers: the final image translates with the int8 models.
FROM ${PYTHON_IMAGE} AS translation-deps
COPY requirements-translation.txt /tmp/requirements-translation.txt
RUN pip install --no-cache-dir --prefix=/install -r /tmp/requirements-translation.txt

# --- whisper runtime: faster-whisper + onnxruntime VAD (T14) ---------------
# Whisper on the same CTranslate2 wheel as the translation engine. CPU by
# default; the GPU path needs the NVIDIA runtime + cuBLAS/cuDNN for CUDA 12
# (opt-in via docker-compose.gpu.yml). Models download at first use into
# /state/models.
FROM ${PYTHON_IMAGE} AS whisper-deps
COPY requirements-whisper.txt /tmp/requirements-whisper.txt
RUN pip install --no-cache-dir --prefix=/install -r /tmp/requirements-whisper.txt

# --- system tools shared by the test and runtime stages -------------------
FROM ${PYTHON_IMAGE} AS runtime-base
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
COPY --from=alass /usr/local/bin/alass /usr/local/bin/alass
COPY --from=python-deps /install /usr/local
COPY --from=translation-deps /install /usr/local
COPY --from=whisper-deps /install /usr/local
COPY --from=translation-models /opt/models /opt/models

# --- tests: the unit suite runs as part of the build ----------------------
FROM runtime-base AS tests
WORKDIR /app
COPY cinema_worker ./cinema_worker
COPY tests ./tests
# Smoke checks: every binary and module the sync/translate paths need, then a
# real translation with every converted model, or fail the build.
RUN ffmpeg -version | head -n 1 \
    && alass --version \
    && ffs --version \
    && python -c "import webrtcvad, numpy; print('webrtcvad+numpy ok', numpy.__version__)" \
    && python -c "import ctranslate2, sentencepiece; print('ctranslate2', ctranslate2.__version__, 'sentencepiece ok')" \
    && python -c "import faster_whisper; print('faster-whisper', faster_whisper.__version__)" \
    && ffmpeg -v error -f lavfi -i anullsrc=r=16000:cl=mono -t 1 /tmp/smoke.wav \
    && python -c "from faster_whisper.audio import decode_audio; n=len(decode_audio('/tmp/smoke.wav', sampling_rate=16000)); assert n>0; print('whisper audio decode ok', n)" \
    && python -m cinema_worker.synctool --help > /dev/null \
    && python -m cinema_worker.translate_tool --help > /dev/null \
    && python -m cinema_worker.translate_tool pairs \
    && python -m cinema_worker.translation.smoke
RUN python -m unittest discover -s tests -v

# --- runtime --------------------------------------------------------------
FROM tests AS runtime
# Same uid/gid as the rest of the stack (PUID/PGID in .env) so the subtitle
# files the worker writes next to the media are owned like the media itself.
ARG PUID=1000
ARG PGID=1000
RUN groupadd --gid "${PGID}" worker \
    && useradd --uid "${PUID}" --gid "${PGID}" \
        --no-create-home --home-dir /app --shell /usr/sbin/nologin worker
# STATE_DIR (download cache, quota counters, API login, VAD timelines, sync
# scratch) is a Docker volume. A new named volume copies this directory's
# owner, so it must belong to the worker user; otherwise the volume is
# root-owned and the worker gets EACCES (seen live in T11).
RUN mkdir -p /state && chown "${PUID}:${PGID}" /state
# Hugging Face cache (faster-whisper model download, T14). The worker user's
# home (/app) is read-only for it, so the default ~/.cache/huggingface fails
# with "Permission denied" the first time a model is fetched (seen live in
# the T16 acceptance run). Keep it on the writable state volume instead.
ENV HF_HOME=/state/huggingface
USER ${PUID}:${PGID}
CMD ["python", "-m", "cinema_worker"]
