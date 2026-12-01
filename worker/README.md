# Subtitle worker (Python 3.12)

Background container that keeps the subtitle of every imported movie up to
date. It talks to the backend over an **internal HTTP API** and never opens
the database (the SQLite file lives on a Docker Desktop bind mount, where
cross-container locking is not reliable).

T10 built the loop, the contract and the `sidecar` stage; **T11** adds the
`opensubtitles` stage (hash-first search, ranked candidates, quota-aware
one-at-a-time downloads, cache). Sync (T12), translation (T13) and Whisper
generation (T14) plug into the same stage list.

- Design: `docs/ARCHITECTURE.md` § *Subtitle pipeline* and § *Components >
  Subtitle worker*.
- Plan and contract: `odd/tasks/cinema-phase1.md` (T10 contract **L22**, T11
  design **L24**).

## What the worker does

1. Claims one job at a time from the backend: the oldest item whose media is
   `ready`, whose subtitle state is `pending`, and whose `subtitle_retry_at`
   is unset or already past.
2. Reports `searching` progress.
3. Runs the stages in order, keeping the tracks each one produced:
   `sidecar` → `opensubtitles`. It stops as soon as every wanted language is
   covered, so a local `.srt` never costs an OpenSubtitles download.
4. Posts the result: `ready` with all tracks, `none`, or — when a source asked
   for one — `none` plus `retryAfterSeconds` and a short `detail`.
5. Sleeps `WORKER_POLL_SECONDS` only when the queue was empty.

Failures: a stage raising posts `{state: "failed", error}` and the loop keeps
polling. A backend that is not up yet (or a token file that does not exist
yet) is retried with exponential backoff, capped at 60 s. `SIGTERM`/`SIGINT`
finish the job in flight and exit `0`.

### `sidecar`

Looks next to the video for subtitles that are already there:

| File next to the video    | Result                     |
| ------------------------- | -------------------------- |
| `<basename>.es.srt`       | track `es`                 |
| `<basename>.es.vtt`       | track `es`                 |
| `<basename>.spa.srt`      | track `spa` (2–3 letters)  |
| `<basename>.srt`          | track `und` (unknown)      |
| `<basename>.es.forced.srt`| skipped (`forced`)         |
| anything for another language | skipped                |
| anything outside `LIBRARY_DIR` | rejected               |

`.srt` wins over `.vtt` for the same language, and tracks come back in the
requested language order with `und` last.

### `opensubtitles` (L24)

Registered **only** when `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USERNAME`
and `OPENSUBTITLES_PASSWORD` are all set; otherwise one log line says the
source is disabled and the pipeline is just `sidecar`.

For each wanted language the search order is:

1. `moviehash` — the OpenSubtitles hash of the file itself (size + first and
   last 64 KiB), so the subtitle was made for *this* rip. Files under 128 KiB
   have no hash and are skipped.
2. `imdb_id` — numeric, without `tt` or leading zeros (`tt0083658` → `83658`).
3. `tmdb_id`.

All hits are deduplicated by `file_id` and ranked (`cinema_worker/ranking.py`):
requested language, hash match, `from_trusted`, not `hearing_impaired`,
release-name similarity to the video file (resolution/source/codec/group
tokens weigh more), then `download_count`. AI/machine translations are used
only when nothing else exists.

Candidates are then tried **one at a time**: a download happens only when the
previous candidate failed validation, so the daily allowance is never spent on
a guess. Validation (`subtitle_text.py`) decodes UTF-8 → cp1252 → Latin-1,
requires a `-->` cue, and rejects HTML, empty bodies and files over 2 MB. The
accepted file is written as `<video basename>.<lang>.srt` next to the video
(atomic temp+rename, mode `644`), because that is what the backend serves and
what T12 will sync. A `validator(path) -> bool` hook lets T12 plug sync/VAD
scoring in without touching this module.

Nothing found for a wanted language → English is tried last (unless it was
already wanted) and stored as `<basename>.en.srt`; T13 translates it later.

#### State file and cache (`STATE_DIR`, default `/state`)

`/state/opensubtitles.json` (mode `600`, atomic writes) keeps the API session
token + expiry, the `base_url` the login returned, the login block, and the
quota (`remaining`, `reset_at`). `/state/cache/opensubtitles/<file_id>.srt`
keeps every downloaded raw file: a re-run never pays the quota twice for the
same file. Both live on the `worker-state` Docker volume — never on the
Windows bind mount.

#### Quota and rate limits

The free account allows a small number of downloads per day. Before a
download the worker checks `remaining`; when it is `0` and `now < reset_at` it
does not touch the API at all and asks for a retry after
`reset_at - now + 5 min` (never less than a minute). An HTTP `406` and an
exhausted state behave the same way; `429` is retried once honouring
`Retry-After`; network failures and `5xx` ask for a retry in 15 minutes;
rejected credentials ask for one in an hour and are not retried before then.
Requests are paced to at most 4 per second. The api key, the password and the
token are never logged.

Searching does not consume quota, so a retry costs a download only when it
finds something.

## Contract with the backend (L22 + L24)

All routes are under `/api/internal` and require
`Authorization: Bearer <token>` (else `401 {error:"unauthorized"}`):

| Route | Result |
| ----- | ------ |
| `POST /subtitle-jobs/claim` | `200 {job:{itemId, tmdbId, imdbId, title, year, filePath, languages}}`, or `204` when empty |
| `POST /subtitle-jobs/:itemId/progress` | `204`; body `{state: searching\|syncing\|translating\|generating, detail?}` |
| `POST /subtitle-jobs/:itemId/result` | `204`; body `{state: ready\|none\|failed, error?, detail?, retryAfterSeconds?, tracks:[{language, path, source, autoGenerated}]}` |

- The token is `WORKER_TOKEN` when set, otherwise the file the backend
  generates at `DATA_DIR/worker.token` (`/data/worker.token` in the
  container). A `401` re-reads that file once and retries.
- `retryAfterSeconds` (integer, 60–172800) is honoured by the backend: the
  item goes back to `pending` with `subtitle_retry_at = now + retry` and the
  tracks of the result are kept. Without it the reported state is final.
- Every track `path` must be inside `LIBRARY_DIR` (`/library`). Backend and
  worker mount `MEDIA_ROOT` at the same path, so the paths are identical on
  both sides.
- `source` is one of `sidecar`, `opensubtitles`, `subdl`, `translated`,
  `generated`.

## Configuration

| Variable | Default | Meaning |
| -------- | ------- | ------- |
| `BACKEND_URL` | `http://backend:8080` | backend base URL |
| `WORKER_TOKEN` | *(empty)* | token; empty = read the token file |
| `WORKER_TOKEN_FILE` | `/data/worker.token` | token file the backend writes |
| `SUBTITLE_LANGUAGES` | `es` | fallback when a job omits `languages` |
| `WORKER_POLL_SECONDS` | `10` | idle poll interval |
| `LIBRARY_DIR` | `/library` | root every track path must stay inside |
| `STATE_DIR` | `/state` | quota/login file + download cache (Docker volume) |
| `OPENSUBTITLES_API_KEY` | *(empty)* | api key from opensubtitles.com/consumers |
| `OPENSUBTITLES_USERNAME` | *(empty)* | account user name |
| `OPENSUBTITLES_PASSWORD` | *(empty)* | account password |
| `OPENSUBTITLES_BASE_URL` | `https://api.opensubtitles.com/api/v1` | API base, overridden by tests |
| `SUBDL_API_KEY` | *(empty)* | reserved; subdl is not implemented yet |

## Layout

```
cinema_worker/
  __main__.py            poll loop, logging, signals, stage registration
  config.py              environment → Config (and language normalisation)
  client.py              HTTP client for the three internal routes (typed errors)
  pipeline.py            stage runner, StageOutcome/Track/JobResult, selection
  sidecar.py             the `sidecar` stage (subtitle files next to the video)
  moviehash.py           the OpenSubtitles 64-bit file hash
  opensubtitles.py       API client: login/token cache, search, download, quota
  opensubtitles_stage.py the `opensubtitles` stage (search order, one at a time)
  ranking.py             pure candidate ranking
  subtitle_text.py       decode ladder, validation, newline normalisation
  state.py               atomic writes, state file, download cache
tests/                   unittest suite + fake backend and fake OpenSubtitles
```

`pipeline.Pipeline` takes a list of stages; each stage exposes `name`,
`state` (the progress state it reports) and `run(job, wanted)` returning
tracks or a `StageOutcome` (tracks plus an optional retry). T12 `sync`, T13
`translate` and T14 `generate` append to the same list.

## Tests

Stdlib `unittest` only (no pytest), from `worker/`:

```bash
python -m unittest discover -s tests -v
```

The client and stage tests start a fake backend **and** a fake OpenSubtitles
server with `http.server` on ephemeral ports, so headers, status codes, the
token-refresh path, `429`/`406` handling and the download cache are exercised
over real sockets. Tests keep scratch state in system temp directories, never
in the repository.

In the container the suite runs as part of the image build
(`docker compose build worker`), and can be re-run on the built image:

```bash
docker compose run --rm worker python -m unittest discover -s tests -v
```

## Docker

```bash
docker compose build worker     # runs the unit tests in the image build
docker compose up -d backend worker
docker compose logs -f worker
```

The image is `python:3.12-slim` and the process runs as uid/gid `1000`
(`PUID`/`PGID` build args), so files written next to the media are owned like
the media itself. No ports are published. `DATA_ROOT` is mounted read-only
(token file); `MEDIA_ROOT` is mounted at `/library`; `worker-state` is mounted
at `/state`. No ffmpeg/whisper yet — T12/T14 add them.
