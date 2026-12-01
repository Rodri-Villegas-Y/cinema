# Cinema subtitle worker (own code — Python 3.12, stdlib only).
#
# Stages: `sidecar` (subtitles next to the video) and, since T11,
# `opensubtitles` (hash-first search, quota-aware downloads) — still stdlib
# only. The unit tests are part of the build: `docker compose build worker`
# fails when they fail, and the tests stay in the image so they can be re-run:
#
#   docker compose run --rm worker python -m unittest discover -s tests -v
#
# T12–T14 add the real toolchain (alass, ffsubsync, faster-whisper) to this
# image; today it deliberately ships nothing but the standard library.
ARG PYTHON_IMAGE=python:3.12-slim

FROM ${PYTHON_IMAGE} AS tests
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app
WORKDIR /app
COPY cinema_worker ./cinema_worker
COPY tests ./tests
RUN python -m unittest discover -s tests -v

FROM tests AS runtime
# Same uid/gid as the rest of the stack (PUID/PGID in .env) so the subtitle
# files the worker writes next to the media are owned like the media itself.
ARG PUID=1000
ARG PGID=1000
RUN groupadd --gid "${PGID}" worker \
    && useradd --uid "${PUID}" --gid "${PGID}" \
        --no-create-home --home-dir /app --shell /usr/sbin/nologin worker
# STATE_DIR (download cache, quota counters, API login) is a Docker volume. A
# new named volume copies this directory's owner, so it must belong to the
# worker user; otherwise the volume is root-owned and the worker gets EACCES
# (seen live in T11).
RUN mkdir -p /state && chown "${PUID}:${PGID}" /state
USER ${PUID}:${PGID}
CMD ["python", "-m", "cinema_worker"]
