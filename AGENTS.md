# AGENTS.md

Guidance for AI coding agents (and humans) working on this repo. What the
project is and how it is laid out: [README.md](README.md). Design:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Plan, specs and decision log:
[odd/tasks/cinema-phase1.md](odd/tasks/cinema-phase1.md) — read the relevant
task row and `## Log` entries before changing behaviour; append a Log entry
for decisions and live findings. Open work and where to resume:
[odd/tasks/next-steps.md](odd/tasks/next-steps.md).

## Commands

```bash
npm ci
npm test --workspace backend && npm run typecheck --workspace backend
npm test --workspace web && npm run typecheck --workspace web && npm run build --workspace web
cd worker && PYTHONPATH=. python -m unittest discover -s tests   # ~50 s
docker compose config --quiet   # after any compose/env change (also with -f overrides)
```

Run the full suites of every package you touch before finishing.

## Conventions

- English for code, comments, docs, commit messages (Conventional Commits).
- Test-first for behaviour changes. Tests go through public interfaces and
  assert every observable effect (status, body, stored state, emitted events).
  Keep existing tests green; change an assertion only deliberately.
- A new env var goes in four places: the zod schema (`backend/src/config.ts`)
  or `worker/cinema_worker/config.py`, `env.example`, `docker-compose.yml`, and
  the docs (`docs/INSTALL.md` or `worker/README.md`).
- Database changes: append a migration at the **end** of `MIGRATIONS`
  (`backend/src/db.ts`) and update the tests that assert the version list.
- Never commit `.env` or `data/`; never print secrets. Activity-log messages
  and worker progress details must not contain API keys, magnet URLs, tokens
  or absolute paths (basename only).

## Invariants (do not break)

- The worker **never** opens SQLite: it only uses the backend's internal API
  (`/api/internal/*`, bearer token). A contract change updates both sides and
  their tests.
- Subtitles never gate media: media and subtitle states are independent.
- Any path the backend serves or deletes must pass `resolveLibraryPath`
  (inside `LIBRARY_DIR`); deletes are confined to `media/movies/<folder>/`.
  One exception: the orphan cleanup (`backend/src/torrent-cleanup.ts`)
  removes a top-level entry of `torrents/<entry>` that nothing needs — never
  `media/`, never through a symlink, and nothing at all when a lookup fails.
  It runs when the user confirms names in Settings and, on its own, only for
  the `kept_entries` and `previous_releases` of a movie that just became
  `ready`.
- Re-requesting a movie that is `ready` / `downloading` / `importing` is a
  no-op, except that a `releaseId` naming another release switches a
  `downloading` one: its torrent is stopped, not removed, and the download
  keeps running if the switch cannot be completed.
- The torrents and entries of an item's `previous_releases` are kept until the
  item is `ready` or removed; the app never starts one the user did not choose.
- A torrent without a root folder has `torrents/` as its path: an import reads
  only that torrent's file list, never the whole directory.
- The SPA shell (`index.html`) is served with `Cache-Control: no-store`; hashed
  `assets/*` are `immutable` (TV browsers cache aggressively).

## Learned the hard way (only visible against real services)

- **Jellyfin 12** accepts only `Authorization: MediaBrowser Token="…"`; find
  items by `ProviderIds.Tmdb`, never by title (Jellyfin's name differs from
  TMDB's localized title). `PlaybackInfo` ignores `AudioStreamIndex` unless
  `MediaSourceId` is sent with it (it silently answers the default track).
- **qBittorrent** queues torrents beyond its active limit and a queued magnet
  never fetches metadata: force-start while waiting for the file list.
- **@fastify/websocket** (11.x) calls the `/ws` handler with
  `(request, reply)` instead of `(socket, req)`; the web app therefore also
  polls every 5 s (`web/src/lib/live.ts`).
- **Worker image**: dependencies are pinned and the build runs the unit tests
  and smoke checks. `av` must stay < 17 for faster-whisper 1.2.1; `HF_HOME`
  lives on the `/state` volume (the app dir is read-only for the worker user).
- **Whisper** language auto-detect is unreliable: transcribe in TMDB's
  `original_language`.
- **Windows + Docker Desktop**: run compose through `cmd.exe /c "docker
  compose …"` (from WSL, `X:/` bind paths fail and exported env vars do not
  reach Docker). Published ports answer only on localhost; the TV goes through
  `tools/lan-proxy.mjs`.
