# Cinema subtitle worker (Python 3.12).
#
# Stages: `sidecar` (subtitles next to the video) and `opensubtitles`
# (hash-first search, quota-aware downloads), plus the T12 sync/validation
# toolchain: ffmpeg (audio → 16 kHz mono PCM), webrtcvad (speech frames),
# alass and ffsubsync (align a downloaded subtitle to the film).
#
# The unit tests are part of the build: `docker compose build worker` fails when
# they fail, and the tests stay in the image so they can be re-run:
#
#   docker compose run --rm worker python -m unittest discover -s tests -v
#
# The build also smoke-checks every binary it adds (ffmpeg, alass, ffs,
# webrtcvad, numpy), so a broken base image or a moved upstream release fails
# here instead of during a live subtitle job.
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

# --- tests: the unit suite runs as part of the build ----------------------
FROM runtime-base AS tests
WORKDIR /app
COPY cinema_worker ./cinema_worker
COPY tests ./tests
# Smoke check: every binary and module the sync path needs, or fail the build.
RUN ffmpeg -version | head -n 1 \
    && alass --version \
    && ffs --version \
    && python -c "import webrtcvad, numpy; print('webrtcvad+numpy ok', numpy.__version__)" \
    && python -m cinema_worker.synctool --help > /dev/null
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
USER ${PUID}:${PGID}
CMD ["python", "-m", "cinema_worker"]
