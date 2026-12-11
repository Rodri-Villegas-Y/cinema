# Automatic retry of stalled downloads

Movies that end `stalled` / `no-torrent-found` / `failed` (no seeds, seeder
offline, qBittorrent or indexer down) are retried by the backend by itself,
every hour, like a torrent client that keeps a dead torrent and picks it up
when a seeder shows up. Branch: `feat/stalled-auto-retry`.

## Specs

- **S1** — "cada una hora reintente el download de las pelis en stalled de lo
  contrario quedan alli sin moviento hasta que me acuerde reintentar".
  An item in a retryable state is retried automatically once its retry time
  has come, default every 60 minutes, without any click.
- **S2** — Retryable states (user decision L2): `stalled`, `no-torrent-found`,
  `failed`. Never `rejected` (unsafe payload), never `ready` / `searching` /
  `downloading` / `importing`, never archived items.
- **S3** — Cap (user decision L2): "Tope configurable por variable de
  entorno", default 7 days counted from the first scheduled retry; `0` means
  no cap. Past the cap the item stays as it is until the user retries by hand.
- **S4** — The retry tries the release stored on the item first (a dead
  swarm may have come back), then falls back exactly like a manual download
  (`startDownload`). Nothing else about the download flow changes.
- **S5** — A retry never double-starts: an item with a live download session
  is skipped, and `startDownload` ignores a second start for the same item.
- **S6** — The activity log is not flooded: an automatic retry writes one
  `Automatic retry` line plus the final outcome line, not the full
  torrent-added / waiting-for-metadata chain (the log keeps 500 events/item).
- **S7** — A manual request (`POST /api/library/request`) resets the retry
  window; reaching `importing` / `ready` clears it.
- **S8** — New env vars in four places (config, `env.example`,
  `docker-compose.yml`, `docs/INSTALL.md`): `STALLED_RETRY_INTERVAL_MINUTES`
  (default 60, `0` disables the feature) and `STALLED_RETRY_MAX_DAYS`
  (default 7, `0` = no cap).

## Tasks

| ID | Task | Specs | Route | Risk | Status | Commit |
|---|---|---|---|---|---|---|
| T1 | Migration v15 (`media_retry_at`, `media_retry_since`), library fields, config + env vars (4 places), version-list tests | S3, S8 | inline | none (additive column) | done | `eebabe9` |
| T2 | `auto-retry.ts` sweep service + `startDownload` double-start guard + quiet session + `index.ts` wiring; tests first | S1, S2, S3, S4, S5, S6 | inline | none | done | `116e0d7` |
| T3 | Manual request resets window; `ready`/`importing` clears it; docs (`ARCHITECTURE.md`, phase-1 task table + Log) | S7 | inline | none | done | (this commit) |

Commit policy: one Conventional Commit per task, on the feature branch. Push /
PR / merge are the user's decisions.

## Log

- **L1** (user, original request, verbatim): "consulta, cuando una pelicual queda sin descargar porque no hay semilas o porque el seeder no estaba conectado en ese momento. el worker vuelve a intentar la descarga ? o solo lo intenta cuando uno pincha el download?" → follow-up: "si me interesa porque, porque puede ser por deferencia horaria en donde las pelis esten activas los seeder con sus pc en la noche cuando estoy durmiendo entonces seria bueno, que cada una hora reintente el download de las pelis en stalled de lo contrario quedan alli sin moviento hasta que me acuerde reintentar creo q seria una buena mejora es como cuando uno descarga desde utorrent y puede ser q ese torrent quede pegado varios dias y derrepente comienza a bajar"
- **L2** (user decisions): states = stalled + no-torrent-found + failed; cap = "Tope configurable por variable de entorno" (default 7 days, 0 = no cap).
- **L3** (finding): today nothing retries after `stalled`/`failed`: only `POST /api/library/request` (manual) re-runs those items (`routes/library.ts` ~L420). The worker is not involved in downloads.
- **L4** (design): the retry is "set `searching` + `startDownload`", because `nextCandidate` already tries the stored release first at attempt 0. Lazy scheduling: the sweep (every 60 s) stamps `media_retry_at = now + interval` the first time it sees a retryable item, so no terminal-state code needs to change. `updated_at` is not a usable attempt clock (bumped by any patch).
- **L5** (finding): the working tree showed 19 files as modified on `main` but `git diff --ignore-space-at-eol` is empty: LF in index, CRLF in the worktree. Files touched by this feature are normalised to LF before editing so commits stay small.
- **L6** (finding): migration-version assertions live in four more tests than the exploration listed (`events.test.ts`, `subtitles-api.test.ts` besides `library.test.ts`, `lists.test.ts`); all bumped to 15 deliberately.
- **L7** (decision): the retry window (`media_retry_since`) is cleared only on `importing`/`ready`, not when a retry reaches `downloading`: a swarm that has metadata but no seeds reaches `downloading` and stalls again, and must still hit the cap. Known edge: a download that progresses for days and then stalls counts from the first stall.
- **L8** (decision): rejected-release log lines stay visible in quiet (automatic) runs because the terminal line for `unsafe` relies on them.
