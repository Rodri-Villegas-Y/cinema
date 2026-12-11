# Cinema — Phase 1 implementation plan

Self-hosted, web-only (Smart TV browser) Netflix-style app: TMDB catalog →
on-demand torrent download → subtitle pipeline → playback via Jellyfin.
Design source of truth: `docs/ARCHITECTURE.md`. Workers read this file until
`## Log` and that document before starting a task.

## Specs

- **S1 — Catalog.** "una app web estilo netflix o amazon prime, en onde en
  primera instancia se pueda listar todas las peliculas y series que esten
  disponibles para torrents". Phase 1 lists **movies only** (series = phase
  1.5, per `docs/ARCHITECTURE.md`).
- **S2 — Browse UX.** "una cosa del UI es que liste las peluculas nuevas,
  filtre por genero, peliculas series". Example flow: "dashboard me muestras
  las pelis nuevas, voy a categoria koreanas trhiller".
- **S3 — On-demand download.** "esta disponible para descargar `Hope 2026`,
  la solicito, como no existe en pc server busca el torrents descarga y busca
  subtitulos". And: "el mismo sistema permite realizar la descargar desde en
  backend torrent y subtitulos".
- **S4 — Playable when ready.** "al descargar y tener los subtitulos quede
  como disponible para reproducir". Per architecture: playback must not be
  blocked by subtitle processing (independent states).
- **S5 — Subtitles that fit.** "lo mas complicado siempre son las peliculas
  koreanas que nunca hay subtitulos como se puede resolver alli?" and
  "aveces los subtitulos son varios y no le hacen o esta desfasados como lo
  resuelveria el sistema?". Resolution: search → sync/validate → translate →
  generate (Whisper), per `docs/ARCHITECTURE.md` § Subtitle pipeline.
- **S6 — Quality preference.** "ay mkv de 2gb 4gb 6gb etc como resuelve o
  puede definir preferencia de calidad". Resolution: quality profiles
  (Auto / Max / Minimal / Manual).
- **S7 — Web client only.** "vale entonces en primera instancia que sea solo
  WEB". Reference client: Samsung Tizen 9.0 browser, remote acts as a
  **pointer** (no key events) — validated with `tools/tv-probe`.
- **S8 — Open source, any hardware.** "que sucede si esta app lo utiliza otro
  pc como un notebook mas limitado en hardware, esto en caso que otras
  personas quieran utilizar esto, lo quiero dejar como repo abierto open
  source". Resolution: docker compose distribution, capability tiers,
  degrade-never-break.

## Tasks

Milestones: **M1** browse the catalog on the TV (T1–T5) · **M2** request →
download → watch, without subtitles (T6–T9) · **M3** subtitle pipeline
(T10–T14) · **M4** operations and release readiness (T15–T16).

| ID | Task | Specs | Route | Risk | Status | Commit |
|---|---|---|---|---|---|---|
| T1 | Repo bootstrap: `git init`, monorepo layout (`backend/`, `web/`, `worker/`, `shared/`, `tools/`), README with legal disclaimer + TMDB attribution, LICENSE (AGPL-3.0), `.gitignore`, `env.example` (no leading dot — safety guard blocks `.env*` paths), lint/format/test tooling | S8 | inline | none | done | `83483a5` |
| T2 | `docker-compose.yml`: gluetun + qBittorrent (kill-switch, `network_mode: service:gluetun`), Prowlarr, Jellyfin; single `/data` tree (`torrents/`, `media/`, per-service config dirs); optional GPU override file; localhost-only setup ports, backend is the only LAN port. Verify: `docker compose config` (base + gpu) ✓; runtime kill-switch test deferred to T16 (needs VPN creds) | S3, S8 | inline | item 2, 5 | done | `4421c66` |
| T3 | Backend skeleton (Node.js): config validation (zod), SQLite + migrations, single-admin auth (scrypt + session cookie), health endpoint, WebSocket channel, test setup (vitest), Dockerfile + compose service | S3, S8 | inline | item 2 | done | `6569a97` |
| T4 | TMDB service + catalog API: "new on digital" (`with_release_type=4`), trending, genres, origin country (KR + thriller example), search, movie detail; response cache; tests with mocked TMDB | S1, S2 | worker (context backstop) | none | done | `0c4fb95` |
| T5 | Web SPA skeleton, **pointer-first** UI for a 1536×749 viewport: login, dashboard rows, browse filters, detail page, TMDB attribution; edge-scroll rows; served by backend. Verify on the TV | S1, S2, S7 | worker (context backstop) | none | done | `689939f` |
| T6 | Indexer service: Prowlarr search by TMDB/IMDb id + title, release-name parser (resolution, source, codec, bit depth, audio, group, size, seeders), quality profiles with always-reject rules (cam/TS, H.264 10-bit), on-demand availability endpoint for the detail page | S3, S6 | worker (context backstop) | none | done | `62fffd4` |
| T7 | Torrent service: qBittorrent API; add paused → wait metadata → file-list safety check (no main video / executables / password archives → reject, next candidate); stall timeout → next candidate (bounded); media state machine; progress over WebSocket | S3 | worker (context backstop) | item 2 | done | `132f451` |
| T8 | Import service: pick main video, hardlink into `media/movies/<Title> (<Year>) [tmdbid-<id>]/`, trigger Jellyfin scan, poll until item exists, media → `ready`, enqueue subtitle job | S3, S4 | worker (context backstop) | none | done | `50f7b53` |
| T9 | Playback: frontend capability report → Jellyfin DeviceProfile → `PlaybackInfo` → backend HLS proxy (token never reaches browser); player page with hls.js. Verify on the TV: one H.264 and one **HEVC 10-bit** release play (confirms remux-only claim) | S4, S7 | worker (context backstop) | item 2 | done | `8105c7e`, `b317190` |
| T9c | Player controls (user report L19): overlay controls that auto-hide after inactivity and reappear on pointer movement; progress/seek bar (click/drag to seek) with current time / duration; skip back/forward buttons (±10 s / ±30 s); volume/mute; fullscreen; buffered range; all pointer-first (large hit targets, no key dependency). Verify seeking against the live Jellyfin HLS (seek to the middle of Blade Runner and confirm playback resumes) | S4, S7 | worker (context backstop) | none | done | `da358c5` |
| T10 | Subtitle worker skeleton (Python container, job queue owned by the backend and reached over an internal HTTP API — contract L22, stage progress) + backend WebVTT endpoint with stored offset + player subtitle track and ±0.5 s offset control | S4, S5 | 2 parallel writers (T10a backend+web, T10b worker+compose) | none | done | `8cc34c3`, `93d6e0a`, `be762ac` |
| T10d | Subtitle display fixes (user report L26): (a) stop Jellyfin burning a second subtitle into the video — DeviceProfile declares external subtitle delivery (`f52e913`); (b) render the subtitles in our own overlay placed OVER the picture (not in the black bar under it), OFF hides everything, offset applies to what is shown, size/legibility on the TV | S4, S5, S7 | (a) inline, (b) worker | item 3 (DeviceProfile is shared by all playback) | done | `f52e913`, `955b53a` |
| T11 | Subtitle search: OpenSubtitles hash-first, then imdb id + release-name ranking; target language from config + English fallback; quota-aware one-at-a-time downloads; cache; re-search button. subdl deferred (no key yet). Contract L24 | S5 | 1 writer (worker+backend+web share one contract) | none | done | `28fcdec`, `a20db9e`, `e2a8103` |
| T10e | Subtitle offset visibility (user report L28): Reset button + highlighted value when the stored offset is not 0 (`fb6763e`) | S5, S7 | inline | none | done | `fb6763e`, `3ec3d67` |
| T10f | Subtitle timing after seeks (L32): map the player's media time back to the file's time using the offset hls.js actually applied per buffered fragment, and choose cues ourselves from the fetched VTT | S4, S5 | worker | none | done (superseded by T9d for MP4) | `73cc500` |
| T9d | Direct play for browser-compatible files (L33): MP4/M4V with H.264 (+HEVC when the browser reports it) and AAC (+AC3/E-AC3 when reported) is streamed as the original file with HTTP Range through the backend proxy (no ffmpeg, timeline = file time); HLS only for everything else | S4, S5, S7 | worker | item 3 (playback path shared by every title) | done | `6cb50a4` |
| T12 | Sync & validate: alass → ffsubsync fallback; own VAD speech-overlap score + offset estimate; threshold reject → next candidate (max N downloads per job); calibration CLI. Design L36 | S5 | worker (+ parent calibrates live) | none | done | `ac36cef`, `d4b0da6`, `f1bf6b6` |
| T13 | Translation: pluggable engine; local free default = CTranslate2 + OPUS-MT (Apache-2.0) converted at image build; optional chat engine (Ollama / OpenAI-compatible); cue-aware translation preserving timings; `translate` stage + CLI. Design L40 | S5 | worker (+ parent evaluates quality live) | none | done | `0c8f712`, `d273893` |
| T14 | Generation: faster-whisper with VAD, model chosen by capability (`large-v3` int8 on ≥6 GB VRAM), source-language transcription → translate; "auto-generated" flag; GPU yield while a transcode session is active | S5, S8 | inline | item 4 | done | `d7a6aba`, `a76acea`, `7fa2e4a`, `c2d350c` |
| T15a | Torrent retention, configurable in `.env` (user decision L29): `TORRENT_AFTER_IMPORT=keep|ratio|remove`, `TORRENT_SEED_RATIO`, `TORRENT_SEED_MAX_HOURS`, `TORRENT_RETENTION_DRY_RUN`; periodic sweep purges finished torrents of `ready` items (media file verified first) | S3, S8 | worker (context backstop) | item 1 (deletes files: guarded + dry-run) | done | `42f87e7` |
| T15 | Storage service + settings UI: disk usage, minimum free space guard, delete item (media + subtitles + torrent), quality profile and subtitle language settings, capability tier display/override | S6, S8 | inline | item 1 | done | `7ca4e5d`, `81eef6e`, `9faa576`, `ea57a02`, `f418abe` |
| T16 | Release readiness: install guide (Linux reference, Windows WSL2 caveats, CPU-only tier, **LAN access on Windows + Docker Desktop: why published ports answer only on localhost, `tools/lan-proxy.mjs`, running it as an automatic service (Scheduled Task at logon or NSSM) and the firewall rule for its port — user request L35**), end-to-end acceptance on the TV with the S2/S3 flow (Korean thriller → request → download → subtitles → play) | S1–S8 | inline | none | done — docs/installer + on-TV acceptance; VPN kill-switch left optional (user decision) | (this commit) |
| T17 | Per-item activity log (user request L48): an `item_events` table (`item_id, at, stage, message`), written by the backend at every transition (requested, release picked, torrent added, metadata waiting/received, queued, downloading %, imported, ready, stalled + reason, retry) and by the worker over the internal API (searching, sidecar found, subtitle found/rejected/synced, translating en→es, generating, ready/none + detail); shown as a "Log" section on the movie/library item page, live over WebSocket | S3, S4, S5 | 2 parallel writers (T17a backend+web, T17b worker) | item 3 (extends the internal worker contract) | done | `a27055f`, `f69fbc8` |
| T18 | Download robustness (L48 diagnosis): qBittorrent queueing (`max_active_downloads=3`) leaves new magnets in `queuedDL` where metadata is never fetched, and one dead swarm hogs the only slot → `metadata_timeout`. Force-start while waiting for metadata, treat `queuedDL` as waiting (not failure), configurable `TORRENT_METADATA_TIMEOUT_MS` (default 3 min), skip a dead swarm for the next candidate, clear error text in the UI | S3 | inline | none | done | `a8247ae` |
| T19 | Source language for generation (L49): store TMDB `original_language` on the item (migration v8), send it in the claim (`originalLanguage`), and make the `generate` stage transcribe with it instead of Whisper's 30-second auto-detect; when it is unknown, detect over several segments and refuse to deliver a track whose detected language is not plausible | S5 | inline | none | done | `f4c0c0a` |

Follow-up feature (not part of phase 1): [stalled-auto-retry](stalled-auto-retry.md)
— stalled / not-found / failed downloads are retried hourly.

Commit policy: one Conventional Commit per task (≈400 authored lines max;
split larger ones), on a feature branch. Tasks with a Risk item get their own
commit for native review. Push / PR / merge are the user's decisions.

## Log

- **L1** (original request, verbatim): "es factible tener una app web estilo
  netflix o amazon prime, en onde en primera instancia se pueda listar todas
  las peliculas y series que esten disponibles para torrents. la gracia es el
  listado sea acorde a lo que existe que faltible o de donde sacar estar
  info. el fin es si existe para descargar, es que el mismo sistema permite
  realizar la descargar desde en backend torrent y subtitulos y al y al
  descargar y tener los subtitulos quede como disponible para reproducir,
  como se puede reproducir un mkv que esta en un PC local que sirve la app,
  la duda tecninca es quien reproduce la video o pelicula? la TV en su
  navegador sejecutando la app local o el pc que esta sirviendo la app y que
  descargo la pelicula?"
- **L2** — Decisions: web-only phase 1; hybrid route (custom UI + backend,
  Jellyfin/qBittorrent/Prowlarr underneath); open source; architecture
  reviewed and corrected (`docs/ARCHITECTURE.md`).
- **L3** — Evidence (`tools/tv-probe`, TV 192.168.1.123): Tizen 9.0,
  SamsungBrowser 8.0 / Chrome 120, remote TM2350E. Zero key events, pointer
  + click + wheel only. MSE claims H.264, HEVC Main/Main10, AV1, AAC, AC3,
  E-AC3; MKV not playable. Viewport 1536×749 @ DPR 1.25.
- **L4** — Reference server: Ryzen 7 5800X, 32 GB RAM, GTX 1660 Ti 6 GB,
  Windows 10 Pro, LAN IP 192.168.1.91.
- **L5** — User: "si apaga el servicio en puerto 8099, y crea el plan".
  Probe server stopped; this plan created. Open decisions before T1:
  license, backend/frontend stack.
- **L6** — User decisions: license "AGPL-3.0 (recomendada)"; stack
  "TypeScript: Fastify + React/Vite" → backend Node 22 + TypeScript +
  Fastify + better-sqlite3 + vitest; web React + Vite + TypeScript +
  hls.js; worker Python 3.12; `shared/` API types. T1 unblocked.
- **L7** — T1 execution: env template named `env.example` (no leading dot)
  because the repo safety guard blocks any `.env*` path; content is empty
  placeholders only.
- **L8** — T2 execution: docker compose validated with `docker compose
  config` (base and +gpu override). qBittorrent uses `network_mode:
  service:gluetun` (kill-switch) and is reached by the backend at
  `http://gluetun:8080`. Setup ports (Jellyfin 8096, Prowlarr 9696,
  qBittorrent 8080) bound to 127.0.0.1 only. gluetun env vars use its
  canonical names (OPENVPN_USER/PASSWORD, WIREGUARD_PRIVATE_KEY/ADDRESSES).
  Runtime kill-switch test deferred to T16 — needs user VPN creds in `.env`.
- **L9** — T3 execution (`6569a97`): backend skeleton. Verified: `tsc
  --noEmit` clean; 8 vitest tests pass (health + auth: wrong password 401,
  login sets httpOnly session cookie, me/logout flow). Smoke test: server
  binds, `/api/health` → `{"status":"ok"}`, login 401/200. Backend added to
  compose (only LAN port, healthcheck); qBittorrent WebUI moved to
  localhost:8081 (backend owns 8080). Node is v24 via cmd.exe, not in bash
  PATH; 127.0.0.1 curl was refused in this MSYS shell but LAN IP works
  (environment quirk, not an app bug).
- **L10** — T4 execution (`0c4fb95`): delegated to gentle-ai-worker (context
  backstop). 26 tests green (TDD RED→GREEN), `tsc --noEmit` clean. Added
  requireAuth preHandler (401), TMDB client (`with_release_type=4` for
  digital releases, 5-min TTL cache, injectable fetch), `/api/catalog/*`
  routes (home/genres/movies/search/movie/:id), upstream error mapping
  401/404→502, 429→503. Language fixed es-ES; list payloads carry only
  genre_ids (detail returns genre names).
- **L11** — T5 execution (`689939f`): delegated to gentle-ai-worker. React 19
  + Vite 8 SPA: pointer-first (click hit targets, edge-wheel rows, on-screen
  keypad), screens Login/Dashboard/Browse/Detail/Library, TMDB attribution,
  dev proxy `/api`+`/ws`→8080. Backend `web.ts` serves `web/dist` via
  @fastify/static with SPA fallback (reserved `/api`+`/ws`). 34 backend + 28
  web tests green, both tsc clean, Vite build OK. Follow-up: Dockerfile now
  also builds the web SPA into the image (`WEB_DIST_DIR=/app/web/dist`) and
  installs a C++ toolchain so better-sqlite3 compiles; .dockerignore no
  longer excludes `web/`. On-TV check of edge-wheel + keypad still owed.
- **L12** — Docker fix (`91429a3`): `node:22-slim` lacks a C++ toolchain, so
  better-sqlite3 fell back to node-gyp and failed. Fix: build stage installs
  python3/make/g++, runs `npm prune --omit=dev`, runtime copies node_modules
  (no recompile). Image smoke test OK: localhost:8199 serves SPA at `/`,
  `/api/health` 200, `/api/nope` JSON 404. Docker Desktop note: published
  ports are reachable on the host's localhost but NOT on LAN IP 192.168.1.91
  in this WSL2 setup — T16 must cover LAN exposure for the TV.
- **L13** — T6 execution (`62fffd4`): delegated to gentle-ai-worker. 76 tests
  green (worker noted it wrote modules+tests in one pass; mutation check made
  7 tests fail). Dependency-free release parser; quality profiles
  (auto/max/minimal/manual; always-reject CAM/TS/TC/SCR + H.264 10-bit);
  Prowlarr client (tmdbid→title fallback, 2-min cache); migration v2 `items`;
  `/api/library/{availability,items,request}`. Manual profile auto-picks top
  candidate; `env.example` gains QUALITY_PROFILE + HARDWARE_TRANSCODE.
- **L14** — T7 execution (`132f451`): delegated to gentle-ai-worker. 115 tests
  green (39 new). qBittorrent v2 client (login cache, 403 re-login); pure
  safety classifier (executable-first, no-video, archive-only); download
  orchestrator (paused add → metadata wait → safety → start; bounded 3-attempt
  fallback; stall + metadata timeouts; completion → `importing`); migration v3
  `download_path`; WS hub broadcast; request enqueue fire-and-forget. Config
  adds DOWNLOAD_POLL_MS + TORRENT_STALL_TIMEOUT_MS. No live qBittorrent run
  (fake-fetch only) — T16.
- **L15** — T8 execution (`50f7b53`): delegated to gentle-ai-worker. 131 tests
  green (16 new). Jellyfin client (refreshLibrary, findMovieByTmdbId); import
  service (largest-video hardlink to `media/movies/<Title> (<Year>)
  [tmdbid-<id>]/`, EXDEV copy fallback, EEXIST idempotent, ready + subtitle
  enqueue, best-effort Jellyfin confirm); VIDEO_EXTENSIONS shared from
  safety.ts.
- **L16** — T9 execution (`8105c7e` backend + `b317190` web): delegated to
  gentle-ai-worker (two halves). Backend: playback service (DeviceProfile —
  MKV forbidden, HEVC/AC3 capability-gated, H.264/AAC transcode fallback),
  HLS proxy (`/api/playback/:id/stream*`) strips api_key + rewrites absolute
  Jellyfin URLs; 150 tests green. Web: PlayerScreen (hls.js, capability
  detect, pointer controls), Library screen, Detail
  availability/Download/Play, 401→login; 54 tests green, build OK (hls.js
  bundle ~825kB). On-TV HEVC10 + autoplay check still owed — T16.
- **L17** — Live M2 test (no VPN, user-authorized). Fixes found only against
  real services: qBittorrent 5.x login 204 + `QBT_SID_<port>` (`d5b2b65`);
  paused magnets expose no files (`5499899`); qBittorrent save path
  `/downloads` + path translation (`5a4c0f9`); bare-hash magnets had 0
  trackers, YTS needs imdbid search + year/id filter, stall must delete,
  409 = already added, peer port 6881 published, storage split
  `DATA_ROOT` (config) / `MEDIA_ROOT` (torrents+media, single `/library`
  mount) (`f79f664`). Verified live: Blade Runner (1982) via imdb
  tt0083658, 20 trackers, ~19 MB/s, `downloading` → `ready`, hardlinked to
  `X:\Cinema\media\movies\Blade Runner (1982) [tmdbid-78]\Blade Runner
  (1982).mp4` (no copy fallback). Playback pending Jellyfin setup.
- **L18** — Live playback (Jellyfin 12.4.0). Jellyfin 12 accepts only the
  `Authorization: MediaBrowser Token=` header (X-Emby-Token and `?api_key=`
  → 401) (`58c2430`); PlaybackInfo needs a `UserId` (400 without) and
  returns a direct-play source for compatible MP4, so the backend now sends
  the admin UserId + EnableDirectPlay/DirectStream=false +
  AllowVideo/AudioStreamCopy=true to always get HLS remux (`b28f2a4`).
  Verified through the proxy: start 200, streamUrl without host/key, master
  200 (avc1.640029 + mp4a, 1920×800, ~4.4 Mbps = source bitrate → stream
  copy), variant 200 (no key leak), fMP4 segment 200 (512 KB). On-TV play
  still to confirm by the user.
- **L19** — User (verbatim): "ahora si super!! baja y se repoduce la peli,
  ahora podemos seguir con el M3? hay cosas de UI pero talvez ya estan
  planiadas en otros puntos del ODD? ejemplo el btn pausa siempre esta
  visible sobre el video no desaparece. no existe un control de video no se
  puede adelantar o retroceder, no existe barra de progreso de la peli. pero
  si se reproduce la peli y tiene audio". Not planned in T9/T10 (T10 only
  adds the subtitle track + ±0.5 s offset) → new task T9c, done before M3.
- **L20** — T9c execution (`da358c5`): delegated to gentle-ai-worker. Pure
  helpers (controls-visibility, time-format, seek, volume) + PlayerScreen
  overlay (auto-hide 3 s, seek bar with buffered range + drag, −10/+30 s,
  volume/mute, fullscreen, buffering spinner, empty slot for T10 subtitles).
  92 web tests, tsc, Vite build OK. Live seek check through the proxy
  (Blade Runner): VOD playlist, 1177 segments / 117.6 min; segments at 0 %,
  50 %, 90 % all 200. **Finding:** a cold seek waits ~9–24 s for the first
  segments (e.g. 30 %: 11.3 s, 9.3 s), then steady state is fast (46–79 ms
  per segment). Cause not yet isolated; untested hypotheses: ffmpeg/probe
  startup inside Jellyfin and slow reads over the Docker Desktop `X:` bind
  mount. Not verified in a real browser: drag/scrub, fullscreen and cursor
  hiding on the Samsung — owed by the user (T16). The page-level Back button
  moved into the auto-hiding overlay.
- **L21** — User: "antes de pasar a T10 revisa el tema de latencia del seek,
  efectivametne cuando se pone play a la peli demora queda el spinning como
  20 segundos". Measured step by step (live): disk X: read 413 MB/s (not
  the cause); ffmpeg remux alone 64 ms and ~500× realtime (not the cause).
  Causes: (1) Jellyfin wrote HLS segments to `/config/cache/transcodes` = a
  Docker Desktop **Windows bind mount**; while ffmpeg wrote the whole ~2 GB
  film there, each segment took 3–5.5 s → ~16 s before playback;
  (2) `EnableSegmentDeletion=true` added ~2 s to init and ~1 s per early
  segment (A/B on two films). Throttling had no latency effect. Fix: named
  volume `jellyfin-transcode:/transcode` (image dir owned by abc) + backend
  `ensureStreamingSettings` once before the first play (TranscodingTempPath
  =/transcode, throttling on, segment deletion off; config
  `JELLYFIN_TRANSCODE_PATH`). Result (Blade Runner, cold): init 116 ms,
  segments 7–8 ms, ~1.1 s to first frame incl. first-play settings check;
  seek 50 %: 2.0 s first segment then 13 ms; seek 90 %: 320 ms. 197 backend
  tests.
- **L22** — T10 design decision (parent): the Python worker does NOT open
  the backend's SQLite (it lives on a Docker Desktop Windows bind mount;
  multi-container SQLite/WAL locking over it is unreliable). The queue stays
  in the backend DB; the worker talks HTTP. **Contract:**
  - Token: config `WORKER_TOKEN` (optional). If empty, the backend creates a
    random token once in `DATA_DIR/worker.token` (mode 600) and reuses it.
    The worker uses env `WORKER_TOKEN` or reads `/data/worker.token`.
  - Internal routes, prefix `/api/internal`, NO session auth, require
    `Authorization: Bearer <token>` (else 401 `{error:"unauthorized"}`):
    - `POST /api/internal/subtitle-jobs/claim` → 200 `{job:{itemId, tmdbId,
      imdbId, title, year, filePath, languages:["es",...]}}` or 204 when
      none. Atomically picks the oldest item with `media_state='ready'` and
      `subtitle_state='pending'`, sets `subtitle_state='searching'` and
      `subtitle_claimed_at=now`. Items stuck in searching/syncing/
      translating/generating for >30 min are put back to `pending` first.
    - `POST /api/internal/subtitle-jobs/:itemId/progress` body `{state:
      'searching'|'syncing'|'translating'|'generating', detail?}` → 204,
      updates `subtitle_state` + `subtitle_claimed_at`, broadcasts WS
      `{type:'item.subtitles', itemId, state, detail}`.
    - `POST /api/internal/subtitle-jobs/:itemId/result` body `{state:
      'ready'|'none'|'failed', error?, tracks:[{language, path, source:
      'sidecar'|'opensubtitles'|'subdl'|'translated'|'generated',
      autoGenerated}]}` → 204; inserts tracks, sets `subtitle_state`.
      Track paths must be under `LIBRARY_DIR` (else 400).
  - Paths: backend and worker both mount `MEDIA_ROOT` at `/library`
    (`LIBRARY_DIR=/library`), so `filePath`/track paths are identical.
  - Import (T8) change: a newly ready item gets `subtitle_state='pending'`.
  - Migration v5: table `subtitles(id PK, item_id → items ON DELETE
    CASCADE, language, path, source, auto_generated 0/1, offset_ms DEFAULT
    0, created_at)` + column `items.subtitle_claimed_at`.
  - Public routes (session auth): `GET /api/subtitles/:itemId` → `{tracks:
    [{id, language, label, source, autoGenerated, offsetMs}]}`;
    `GET /api/subtitles/:itemId/:trackId.vtt` → `text/vtt` (SRT or VTT
    converted, offset applied, `cache-control: no-store`);
    `PUT /api/subtitles/:itemId/:trackId/offset` `{offsetMs}` (integer,
    clamped ±600000) → `{offsetMs}`. Files outside `LIBRARY_DIR` are never
    served.
  - Worker T10 behaviour (skeleton, stdlib-only Python 3.12): loop claim →
    progress `searching` → find sidecar subtitles next to the video
    (`<basename>.<lang>.srt|.vtt`, `<basename>.srt` = `und`) → result
    `ready` with tracks, or `none`. Idle poll `WORKER_POLL_SECONDS` (10),
    backoff on errors, graceful SIGTERM. Real search/sync/translate/
    generate come in T11–T14.
  - Web: subtitles button in the reserved `.player__slot`; menu Off +
    tracks (label = language name, "(auto)" when autoGenerated); selected
    track = `<track kind="subtitles" default>` with `?v=<offset>` cache
    buster; −0.5 s / +0.5 s offset control showing the current offset, PUT
    then reload the track; last language remembered in localStorage.
- **L23** — T10 execution: T10a backend+web (`8cc34c3`, 250 backend + 109
  web tests) and T10b worker+compose (`93d6e0a`, 68 unittest, tests run in
  the image build) built in parallel against L22. Live round-trip found two
  integration bugs the fakes could not: (1) the backend runs as root and
  wrote `worker.token` 0600 root → worker (uid 1000) got EACCES;
  (2) movie folders created by the root import were `755 root` → the worker
  could never write `.srt` files next to the video (needed from T11). Fix
  (`be762ac`): when running as root the backend chowns the token file (every
  start, repairs old files) and new movie folders to `PUID/PGID`; compose
  passes PUID/PGID to the backend. Existing folders repaired once by hand.
  Verified live: stale `searching` items from the old import were re-queued
  and finished `none`; with a test `Blade Runner (1982).es.srt` sidecar →
  worker `state=ready tracks=1` → `GET /api/subtitles/4` lists "Español"
  → `.vtt` 200 `text/vtt` no-store with converted cues → `PUT offset 1500`
  shifts cues by +1.5 s → `.vtt` without session 401 → internal claim with
  only a session cookie 401. The test `.es.srt` stays next to Blade Runner
  for the user's on-screen check (offset currently +1.5 s).
- **L24** — T11 design (parent). Verified live with the user's account:
  login 200, `allowed_downloads=20`/day ("Sub leecher", not VIP), search
  `imdb_id=83658&languages=es` → 64 results; rate limit 5 req/s; User-Agent
  must be descriptive (`Cinema v0.1.0`). Facts from the API docs: base
  `https://api.opensubtitles.com/api/v1`, headers `Api-Key` + `Authorization:
  Bearer <token>` (token from `POST /login`; use the `base_url` it returns;
  login 401 → stop retrying those credentials), `POST /download {file_id,
  sub_format:"srt"}` → `{link, remaining, reset_time_utc, ...}` then GET the
  link; quota exhausted → HTTP 406 with `remaining: 0` + reset time; search
  does not consume quota. **Rules:**
  1. New worker stage `opensubtitles` after `sidecar` (stdlib only). Search
     order: `moviehash` (OpenSubtitles 64-bit hash of size + first/last 64 KiB;
     None for files < 128 KiB) → `imdb_id` (numeric, no `tt`/zeros) → `tmdb_id`.
     Job gains `imdbId`.
  2. Pure, tested ranking: hash match first; then drop ai/machine-translated
     unless nothing else; prefer `from_trusted`, not `hearing_impaired`,
     release-name similarity to the video file name (resolution/source/codec/
     group tokens), then `download_count`.
  3. **One download at a time**, stop at the first that passes validation. The
     validation hook defaults to "looks like SRT" (T12 plugs sync/VAD scoring
     in and loops to the next candidate). Normalise to UTF-8 (utf-8-sig →
     cp1252 → latin-1), require `-->`, reject HTML/empty/>2 MB. Write
     atomically to `<video basename>.<lang>.srt` (temp + rename).
  4. Cache every downloaded raw file by `file_id` in `STATE_DIR/cache/
     opensubtitles/` (compose volume `worker-state:/state`): never pay quota
     twice for the same file.
  5. Quota state in `STATE_DIR/opensubtitles.json` (remaining, reset_at, login
     token + expiry). Before a download: if `remaining==0` and now<reset_at →
     do not call the API. Honour 406/429 (`Retry-After`), keep ≤ 4 req/s.
  6. English fallback: when no wanted-language track was found, also try `en`
     (if not already wanted) and keep it as a track (`<basename>.en.srt`,
     source `opensubtitles`) — T13 translates it later. Tracks from earlier
     stages are kept in the final result.
  7. **Backend contract additions:** result body accepts optional
     `retryAfterSeconds` (int 60–172800). When present and no wanted language
     was delivered, the item goes back to `subtitle_state='pending'` with
     `subtitle_retry_at=now+retry` (migration v6, `items.subtitle_retry_at`);
     claim only takes pending items whose retry_at is NULL or <= now and clears
     it. Worker uses it for quota exhausted (retry at reset_time + 5 min) and
     transient network/5xx errors (15 min). "Nothing found" stays final
     `none` (T14 Whisper is the safety net). Result may also carry
     `detail` (string, for logs/UI).
  8. New public route `POST /api/subtitles/:itemId/retry` (session auth) →
     `subtitle_state='pending'`, retry_at NULL, tracks untouched → 204; web
     Detail screen shows a "Search subtitles again" button when state is
     `none` or `failed`.
  9. Compose passes `OPENSUBTITLES_*`, `SUBDL_API_KEY`, `STATE_DIR` to the
     worker (done by the parent); secrets are never logged.
- **L25** — T11 execution: one writer for worker + backend + web
  (`28fcdec`, `a20db9e`): 211 worker / 270 backend / 114 web tests. The live
  run against the real API found 3 bugs the fake server could not (`e2a8103`):
  (1) the `worker-state` named volume was root-owned and the worker (uid
  1000) got EACCES → `/state` is created and chowned in the image; (2) the
  real `/login` answers `base_url` as a **bare host** (`api.opensubtitles.com`),
  the fake returned a full URL → `normalise_base_url`; (3) a track whose file
  was deleted stayed listed forever → a final result (ready/none) now
  reconciles tracks by path: vanished paths are pruned, tracks still
  reported keep id + user offset; failed/retry results never prune.
  **Verified live** (user's account, 20 downloads/day): Blade Runner (1982)
  hash `4253936802fc8f68` → es subtitle file_id 4429754, 775 cues, UTF-8
  accents OK, written atomically as `<basename>.es.srt`, track
  source=opensubtitles; second run reused the cache (same file in 1 s, quota
  unchanged 19/20); Street Fighter (2026), no stored imdb id → es file_id
  13070499, 1387 cues; quota 18/20, reset 23:59 UTC. Not yet exercised live:
  406 quota-exhausted path, English fallback, "nothing found" (covered only
  by fake-server tests). Test debris cleaned: the fake `.es.srt` was
  replaced by the real subtitle; track 1 offset reset to 0 (it was 2000 from
  my tests).
- **L26** — User (verbatim): "antes de pasar a T12, los sub funcionan pero me
  visualiza 2 subtitulos uno en la pelicula y otro abajo de la imagen, el OFF
  no oculta los subtitulos, las opciones de agregar o quitar segundo solo
  funcan con los subtitulos de abajo. por gusto me gustan + los subtitulos
  sobre la imagen". **Diagnosis (live):** Jellyfin was BURNING the sidecar
  `.srt` into the video: the negotiated stream URL had
  `SubtitleStreamIndex=0&SubtitleMethod=Encode`, and its log showed
  `FFmpeg.Transcode … libx264` for Blade Runner (every other title was
  `Remux … -codec:v:0 copy`). Cause: the admin user's Jellyfin
  `SubtitleMode=Default` auto-selects the sidecar and, with no subtitle
  profile the device accepts, Jellyfin chooses to encode it. That burned
  subtitle cannot be hidden or shifted (symptoms 1–3) and also forced a full
  video re-encode. **`SubtitleStreamIndex=-1` does NOT help** (tried in the
  body and in the query; first fix `6414fe0` was ineffective and was
  replaced). **Fix:** `SubtitleProfiles` vtt/srt/ass with `Method:
  External` in the DeviceProfile (`f52e913`). Verified live: no subtitle
  params in any negotiated URL, Blade Runner back to `FFmpeg.Remux … -map
  -0:s -codec:v:0 copy`, segments 13–677 ms. Street Fighter would have hit
  the same as soon as Jellyfin rescanned its `.srt`. **Part (b)** (position
  over the picture) is a web change: the native `<track>` rendering sits at
  the bottom of the `<video>` element, which for a 2.4:1 film is the black
  bar under the picture. Plan: own DOM overlay computed from the real
  picture rectangle (object-fit: contain), native cues hidden.
- **L27** — T10d part (b) executed by a worker; verified by the parent:
  web 133 tests (+19), tsc, build; the served CSS has `.player__cues` and no
  `::cue` rule. New `picture-rect.ts` (letterbox/pillarbox geometry),
  `cues.ts`; PlayerScreen keeps the `<track>` in `hidden` mode, paints
  `activeCues` into `.player__cues` placed on the real picture, every other
  text track (incl. hls.js) `disabled`; OFF removes the track + overlay.
  **Not verifiable without the Samsung browser** (user to confirm): `hidden`
  tracks still fire `cuechange`, `getCueAsHTML` exists (text fallback
  covers it), ResizeObserver on Tizen 9, font size/position look, offset
  buttons moving the text while paused.
- **L28** — User (verbatim): "wait, 2 preguntas … al ejecutarlo con mi
  reproductor los subtitulos estan sincronizados bn, pero desde cinema estan
  desfasados se esta agregando algunos segundos o algo. en el reproductor los
  tengo con 0 segundos esta raro eso. y la otra pregunta en X:\Cinema tengo
  archivos viejos alli que puedo borrar? en torrents y media estan los
  archivos de mp4 no creo q esten usando ambos uno para descargar y otro para
  visualizar seria redunante no?". **Q1 (desync), measured:** Blade Runner
  `es` track had stored `offsetMs = +1000` (left over from testing the ±0.5 s
  buttons; the menu shows the real stored value). SRT→VTT conversion is exact:
  775 cues, max |vtt − srt − offset| = 0.000 s, first/last cue shifted
  uniformly. The HLS stream keeps the file's timeline (video pts 0.000,
  audio −0.043 s, identical to the source; mid-film segments carry
  source-range timestamps). Not the cause, but noted: the VOD playlist claims
  6.0 s per segment while real stream-copy segments grow to 7.3 s (60 %) and
  10.3 s (90 %) because of the GOP length — hls.js corrects by tfdt, so no
  subtitle shift expected; watch it in T16 on the TV. Offset reset to 0 and a
  Reset button added. **Q2 (disk):** `torrents/` and `media/` hold the SAME
  data: `du` over both counts 6.6 GB total (media shows only 224 KB extra =
  the `.srt` files) → hardlinks, no duplication. Containers mount only
  `X:\Cinema\torrents` and `X:\Cinema\media`; configuration lives in
  `C:\projectjs\cinema\data`. Leftovers safe to delete in `X:\Cinema`:
  `cinema.db*`, `jellyfin\`, `prowlarr\`, `qbittorrent\` (from the
  DATA_ROOT=X:/Cinema experiment). **Finding:** qBittorrent has no seeding
  limits (`max_ratio_enabled=false`), so every torrent seeds forever — with no
  VPN that keeps the user's real IP in the swarm. Policy to decide (user) and
  implement in T15.
- **L29** — User (verbatim): "ha entiendo en torrents es el archivo para
  compartir con otros la pelicula vale, que se configurable en el .env es
  decir si se quiere ahcer la purga la pelicula al descargar para no seguir
  compartiendo y exponer la IP. y asi solo queda la peli en media".
  **Design (parent):** env `TORRENT_AFTER_IMPORT` = `keep` (seed forever,
  today's behaviour), `ratio` (default: seed until `TORRENT_SEED_RATIO`=1.0 OR
  `TORRENT_SEED_MAX_HOURS`=48, 0 = no time cap, then purge; the time cap
  matters because a swarm with no leechers never reaches ratio), `remove`
  (purge as soon as the item is `ready`). `TORRENT_RETENTION_DRY_RUN=true`
  only logs what would be purged. A sweep (every 60 s) purges with
  `qBittorrent delete(hash, deleteFiles=true)`: that removes the `torrents/`
  name; the hardlinked (or copied) file in `media/` stays. **Safety rules:**
  only items `ready` with `file_path` set; the media file must exist, be a
  regular file and non-empty; the torrent must be 100 % finished; NEVER if
  the media path is inside the torrent's download path; one item failing
  never aborts the sweep. Removing the torrent frees no disk space (same
  data) — it only stops sharing.
- **L30** — T15a executed (`42f87e7`, worker): 300 backend tests (+26),
  tsc, compose valid. **Live, dry run only:** with `remove`+dry-run the
  backend logged `would purge` for all 4 seeding torrents (Street Fighter
  ratio 0.13/7.3 h, Blade Runner 0.06/7.2 h, The Eyes 0.00/1.6 h, Breeder
  0.01/0.5 h) and deleted nothing (torrents/ still 4 folders, media files
  unchanged). The REAL purge (qBittorrent delete with files over the Docker
  Desktop X: bind mount, media hardlink surviving) is covered only by unit
  tests: it deletes the user's seeds, so it waits for the user to switch
  `TORRENT_AFTER_IMPORT=remove` in `.env`. Gotchas: env vars exported in the
  WSL shell do NOT reach `cmd.exe`/docker — use `cmd.exe /c "set X=1&& docker
  compose …"`. The default mode is now `ratio` (1.0 / 48 h) and is ACTIVE
  on the running stack (before: seed forever).
- **L31** — User (verbatim): "ya agregue el remove en .env para que
  reinicies, … agregaste el reset y lo probe sigue el desfase, lo probe ahora
  con streeet fighter estaba bn porque no agregue segundo, probe y agregue
  segundos le die reset y sali de la peli y volvi a entrar y quedan con los
  segundos q agregue el reset no funciona queda guardados en algun lado plz
  revisa antes de pasar al T12". **Real purge verified live** with
  `TORRENT_AFTER_IMPORT=remove`: 4 torrents purged, `torrents/` empty, the 4
  media files unchanged byte for byte. **Reset:** the server side is correct
  — after the user's Reset, Street Fighter's stored offset was 0 and the VTT
  served the original timing; an API repro (+0.5, +0.5, PUT 0, re-list) ends
  at 0 with original cues. So the shifted cues came from the browser: the
  `<track src>` pointed at the server URL `…vtt?v=<offset>`, and after Reset
  `?v=0` is a URL the browser had already loaded — a cache can answer it
  regardless of the backend's `no-store`, and the track list response had no
  cache header at all. Root cause not proven on the user's browser (no
  request logs from it). Fix (removes the whole cache class): the player
  fetches the VTT itself with `cache: 'no-store'` and gives `<track>` a Blob
  URL per (track, offset); the track list is fetched `no-store` and the
  backend sends `cache-control: no-store` on it. Verified: 300 backend + 137
  web tests, served bundle uses `createObjectURL`, list and VTT answer
  `no-store`. On-screen confirmation owed by the user. Note: Breeder's track
  has +0.5 s stored by the user's testing.
- **L32** — User (verbatim): "sigo sin ver la correccion del desfase de
  subtitulos hiciste el build? http://localhost:8082/watch/4 puede mirar aca
  pass `…`" (password given in chat; never stored). **Measured with a real
  headless Chrome over CDP** (Windows Chrome, `tools/` scripts, deleted):
  the new bundle and Blob track are live; at currentTime 133.43 the active
  cue is 133.13–137.36 = the SRT (cues follow currentTime exactly). Server
  side, the HLS segments carry the file's timestamps exactly (segment 100
  fetched cold: stamped 595.261 s, same frame in the source at 595.273 s,
  pixel match error 0.00). **Root cause (proven):** instrumenting
  `SourceBuffer.timestampOffset` in Chrome: on a seek to 600 hls.js loads
  segment 93 and sets `timestampOffset = -6.903`. Jellyfin's stream-copy
  playlist says every segment is 6.000 s but real segments cut on keyframes
  and drift; once the drift exceeds a segment duration hls.js re-bases
  `initPTS` so the fragment starts at its playlist time. Picture and audio
  stay together, but `currentTime` = file time − 6.9 s, and the subtitles
  (file time) appear 6.9 s off. Frame matching agreed (+6.75 s at 600,
  r=0.948). Continuous play from 0 has no re-base. Things tried that did not
  help: `AllowOnDemandMetadataBasedKeyframeExtractionForExtensions` +mp4
  (Jellyfin only reads Matroska cues; playlist stayed 6.000; reverted).
  **Fix plan (T10f):** listen to hls.js `INIT_PTS_FOUND` (initPTS/timescale
  = the shift applied) and `FRAG_BUFFERED` (record media range → shift), map
  currentTime → file time with the shift of the fragment covering it, and
  pick cues from our own parsed VTT (no native `<track>` timing). Native HLS
  (no hls.js) keeps shift 0.
- **L33** — T10f verified in real Chrome (`73cc500`): cues match the SRT at
  file time from the start (10/10, 9 with dialogue) and after a seek to 1735
  (10/10, 5 with dialogue), but after several seeks hls.js re-bases with
  large and changing offsets (+38.0, +125.7, −4.3 s), the recorded shift
  went inconsistent (159.9 while the last timestampOffset was 125.7) and a
  seek to 150 landed at 225 — compensating hls.js after the fact is
  fragile. **Decision (parent):** the user's library is MP4 H.264/AAC (YTS),
  which Chrome and the Tizen browser play natively. Stream those as the
  original file with Range (progressive): the timeline IS the file's,
  subtitles align by definition, zero ffmpeg, instant seeks. Keep HLS only
  for files the browser cannot play (MKV, DTS/TrueHD, HEVC where
  unsupported); Jellyfin's MKV remux uses Matroska cues for accurate
  playlists, so the 6 s drift is an MP4-stream-copy problem. Requires Range
  forwarding in the backend proxy (known gap since T9).
- **L34** — T9d executed (`6cb50a4`, worker): backend 341, web 179 tests.
  **Verified in real headless Chrome** (item 4): `delivery=direct`, video src
  `/api/playback/4/file`, hls.js never ran (no `timestampOffset` ever set).
  Painted cue vs SRT at file time: start 10/10, seeks to 802, 1735, 3205,
  357, 5008 all 10/10, +30 s button 10/10, back to 150 9/10 (one sample on
  a cue boundary), 5–9 samples with dialogue each. All 5 library titles
  negotiate `direct`; Range answers 206 `bytes 0-1023/<size>`,
  `accept-ranges: bytes`, `video/mp4`. T10f's hls.js mapping now only
  applies to HLS (non-MP4 / incompatible codecs) and stays best-effort.
  Owed: Samsung browser check of progressive MP4 + seeking.
- **L35** — User (verbatim): "ya probe en la tv y se ve bn y los subtitulos
  tambien super!! y si agregar la documentacion y guia para servicio
  automatico en red local en T16. continua con T12". **Confirmed by the user
  on the Samsung TV:** direct-play video and subtitles look right (T9d, T10d
  overlay, T10f problem gone). LAN access: Docker Desktop on this Windows
  publishes `:8082` only on localhost and its firewall rules
  ("Docker Desktop Backend", inbound Block, Private+Public) stop LAN clients,
  so the TV could not reach it; `tools/lan-proxy.mjs 8083 8082` (zero
  dependencies; streams Range responses, tunnels WebSocket, aborts upstream
  when the client leaves) listens on the LAN — TV URL
  `http://192.168.1.91:8083`. It runs as a background job of this session
  only: **T16 must document it and a boot-time service** (new row text).
- **L36** — T12 design (parent). Facts: the worker image is stdlib-only
  Python 3.12 today; OpenSubtitles quota is ~20 downloads/day, so every
  rejected candidate costs quota. **Per candidate** (the validator hook of the
  `opensubtitles` stage; hash-matched candidates are trusted and skip all of
  this): (1) analyse the downloaded SRT against the video's speech; (2) if it
  is well synced accept it as is; (3) else try `alass` on it, analyse the
  result; (4) else `ffsubsync`, analyse; (5) accept the best variant when it
  passes, writing the SYNCED text as the delivered `<basename>.<lang>.srt`
  (the raw download stays in the cache); (6) else reject and take the next
  candidate, at most `SUBTITLE_MAX_CANDIDATES` (default 3) downloads per job;
  if none passes, result `none` with `detail` naming the best score (T14
  Whisper is the safety net). **Own validation metric (VAD):** ffmpeg decodes
  the film's audio to 16 kHz mono PCM, piped (never a whole-file buffer);
  webrtcvad (`webrtcvad-wheels`, comes with ffsubsync) marks 30 ms frames as
  speech; the speech timeline is cached in `STATE_DIR/vad/` keyed by file
  size+mtime so several candidates (and T14) pay once. `analyse(cues,
  speech)` returns `overlap` (share of cue time with speech), `coverage`
  (share of speech time inside a cue), `f1`, and via FFT cross-correlation
  over ±60 s the `best_lag_s` and `peak_ratio`. Accept rule (thresholds
  configurable, defaults to be CALIBRATED by the parent on the 5 real
  films): `abs(best_lag_s) <= 0.5` and `f1 >= SUBTITLE_MIN_SCORE`. **Image:**
  `ffmpeg` (apt), `alass` (pinned GitHub release binary, verify sha256),
  `ffsubsync` + `webrtcvad-wheels` via pinned `requirements.txt`; build
  smoke-checks every binary; unit tests still run in the build. Tools run
  as subprocesses with timeouts (`SUBTITLE_SYNC_TIMEOUT_SECONDS`, default
  900) behind an injectable runner. **Env:** `SUBTITLE_SYNC=auto|off`
  (`off` = T11 behaviour), `SUBTITLE_MIN_SCORE`, `SUBTITLE_MAX_CANDIDATES`,
  `VAD_AGGRESSIVENESS` (0–3, default 2). **Calibration CLI**
  `python -m cinema_worker.synctool analyse|sync|shift …` prints JSON so the
  parent can measure real thresholds: score of the real subs, of copies
  shifted ±4.5 s / stretched 25→23.976 fps, and what alass / ffsubsync
  recover.
- **L37** — T12 live calibration (worker image `ac36cef`, 4 real films with
  Spanish subs; The Eyes has none). **Good subtitles:** f1 0.445 (Blade
  Runner), 0.544 (Street Fighter), 0.644 (Breeder), 0.704 (Primetime); |lag|
  ≤ 0.21 s; peak_ratio 1.00–1.02. **Blade Runner copies broken on purpose:**
  f1 0.345–0.363 whatever the shift (+1, +2.5, +4.5, +12, −3 s) but `best_lag`
  = the shift (−1.14, −2.64, −4.65, −12.15, +2.85), peak_ratio 1.25–1.31;
  25→23.976 fps stretch: lag ±38–48 s, peak_ratio 1.04. **Repair of +4.5 s:**
  alass f1 0.455 / lag 0.15 in 16.3 s; ffsubsync f1 0.452 / lag 0.03 in 18.6
  s. Speech map of a 2 h film: ~15 s once, then 0.3 s per analysis.
  **Conclusions:** (1) absolute f1 does NOT separate good from bad across
  films (correct Blade Runner 0.445 < a shifted copy of nothing else, but <
  correct Breeder 0.644), so the design default `SUBTITLE_MIN_SCORE=0.5`
  would have rejected the CORRECT Blade Runner subtitle and burnt quota →
  default is now 0.30, a floor against garbage only; (2) the criterion that
  works is the measured offset (`|best_lag| <= 0.5 s`); (3) analysis is so
  cheap that exact-hash candidates are no longer trusted blindly — they rank
  first but are validated like any other (stage change + tests). Not
  measurable with the data: a subtitle of the WRONG film — after a sync tool
  its lag is ~0 by construction, so it could pass; mitigated only by the f1
  floor and by the ranking (imdb/hash/release name). 355 worker tests.
- **L38** — T12 end-to-end on the real pipeline (Blade Runner; the cached
  OpenSubtitles file, a HASH MATCH, shifted +4.5 s in `/state/cache` so no
  quota is spent): worker logged `hash_match=yes score_before=0.345
  method=alass score_after=0.455 verdict=accepted` in 18 s — the old "trust
  the hash" rule would have delivered it shifted. **But checking the
  delivered file cue by cue against the original exposed a defect:** alass
  with its default `--split-penalty 7` moved 14 of 775 cues by more than 1 s
  (first cue −61.46 s) while the global metric looked fine (f1 0.455, lag
  +0.15). Measured on the same bad copy, deviation from the true timing:
  alass default: 14 cues >1 s, max 61.46 s; `--no-split`: 0, max 0.27 s;
  `--split-penalty 30`: 0, max 0.31 s; `--split-penalty 100`: 0, max 0.31 s;
  ffsubsync: 0, max 0.17 s (11–19 s each). **Decisions:** alass runs with
  `--split-penalty 30` (env `ALASS_SPLIT_PENALTY`); and a guard rejects any
  synced variant whose per-cue shift (output vs input, same cue count)
  deviates from the median shift by > 1 s on more than
  `SUBTITLE_MAX_MOVED_FRACTION` (default 0.005) of the cues — a tool that
  moves blocks independently is not trusted without ground truth; the flow
  then falls through to ffsubsync (constant shift + framerate) and, failing
  that, to the next candidate. The global f1/lag cannot see this class of
  error. (Binary name is `alass`, not `alass-cli`.)
- **L39** — T12 verified live after the guard (`f1bf6b6`, 375 worker tests,
  image build runs 376). Real pipeline, Blade Runner, hash-matched candidate
  shifted +4.5 s in the cache (no quota spent): **run A** (defaults, split
  penalty 30): `score_before=0.345 method=alass score_after=0.448 accepted`,
  delivered vs original: median −0.31 s, max 0.31 s, 0 cues off >1 s.
  **run B** (penalty forced back to 7): `alass moved 14/775 cues
  independently (median shift −4.811s) → rejected`, ffsubsync accepted
  (`0.345 → 0.452`), max deviation 0.17 s, 0 off. **Restored case:** the
  untouched original candidate → `method=as-is score 0.445 already in sync`,
  delivered unchanged (it would have been REJECTED with the old 0.5 floor).
  Cleaned: cache restored, test files removed, worker back to defaults.
  Not exercised live: quota-exhausted/406 path, English fallback, "all
  candidates rejected" (fakes only), a wrong-film subtitle.
- **L40** — T13 design (parent). User: "go T13". **Findings:** NLLB-200
  (the first idea) is CC-BY-NC 4.0 → not a sane default for an AGPL open
  repo; Helsinki-NLP OPUS-MT models are Apache-2.0 (pair specific, ~150 MB
  int8). The pre-converted CT2 repo for en-es (`gaudi/opus-mt-en-es-
  ctranslate2`) has no `model.bin`, so convert at BUILD time. **Rules:**
  (1) Engines via `TRANSLATION_ENGINE`: `local` (default) = CTranslate2 +
  OPUS-MT pairs baked in `/opt/models/opus-mt-<src>-<tgt>` (CPU int8, pivot
  via English when no direct pair exists, e.g. ko→en→es for T14); `ollama`
  / `openai-compatible` = ONE chat-completions client (stdlib urllib; Ollama
  via `${OLLAMA_BASE_URL}/v1`, OpenAI via `OPENAI_BASE_URL` + key, model
  `TRANSLATION_MODEL`): batches of ≤ 40 cues plus 3 context cues, JSON array
  answer validated for length, retry halved, finally per cue; `off`.
  (2) Image: a build stage with torch (CPU) + transformers + ctranslate2
  runs `ct2-transformers-converter --quantization int8` for each pair in
  build arg `TRANSLATION_PAIRS` (default `en-es`; users add e.g. `ko-en
  ja-en`), copies `source.spm`/`target.spm`; the final image gets only the
  converted dirs (no torch) and a build smoke test translates "Hello, how
  are you?" and asserts "Hola" in the output; attribution in README.
  (3) Cue text handling, pure and tested: keep `<i> <b> <u>` and `{\an8}`;
  dialogue-dash lines (`- Hi`/`- Hello`) are translated per line and the
  dashes re-added; soft-wrapped lines joined for translation and re-wrapped
  to ≤ 2 lines of ~42 chars; `♪` lines kept; text inside `[..]`/`(..)`
  translated; empty or degenerate output (empty, > 4× length, repeated
  n-gram loop) → retry once with `no_repeat_ngram_size=3`, then keep the
  source text for that cue and count it. (4) Stage `translate` after
  `opensubtitles`: only when a wanted language is still uncovered and an
  earlier stage left a track in another language (prefer `en`, else any with
  a supported pair); writes `<basename>.<lang>.srt` atomically, timings
  copied (the source was already validated by T12), track `source:
  "translated"`, `autoGenerated: true` (UI shows "(auto)"), progress
  `translating`, one log line (cues, seconds, engine, fallbacks); on engine
  failure the job still ends with the source-language track and a `detail`.
  (5) Env: `TRANSLATION_ENGINE`, `TRANSLATION_MODEL`,
  `TRANSLATION_BATCH_SIZE`, `TRANSLATION_THREADS`, `TRANSLATION_MAX_SECONDS`.
  (6) CLI `python -m cinema_worker.translate_tool translate <in> <out>
  --from en --to es`. Parent evaluates quality live: one English subtitle
  from OpenSubtitles (1 quota download) translated and read next to the real
  Spanish one; measures time.
- **L41** — T13 built (`0c8f712`, 538 host / 542 image tests; image 906 MB =
  +245 MB, model 82 MB) and evaluated live. Real English subtitle of Blade
  Runner (OpenSubtitles file 4419119, 1 download, quota now 15): **748 cues
  translated in 13.6 s on CPU (55 cues/s), 0 kept as source**. Reading ~35
  spread samples: mostly natural ("Miras hacia abajo y ves una tortuga,
  Leon", "¿Alguna vez viste a esta chica?"), with model-level slips ("I
  couldn't pass the medical" → "no pude pasar el médico", "Trade at two" →
  "Comercio a las dos"). (The real Spanish column was not comparable: other
  cut, other timing.) **Defect found:** cues with several sentences lose
  sentences — "A tortoise? What's that?" → "¿Una tortuga?"; "No. Four. Two,
  two, four." → "Dos, dos, cuatro."; "Stop right where you are! You know the
  score, pal." → only the 2nd; "Cold! Those are my eyes! Freezing!" → only
  the 2nd. 109/748 cues have ≥ 2 sentences; 13/501 cues came out < 60 % of the
  English length; total length ratio 1.02 vs the usual 1.15–1.25. **Fix
  (T13b):** split each cue (and each dialogue-dash line) into sentences,
  translate every sentence as its own unit, rejoin; conservative splitter
  (no split after Mr./Mrs./Dr./St./initials like J.F.).
- **L42** — T13b executed (`d273893`, 564 host / 568 image tests) and
  re-measured on the SAME English subtitle: every sentence dropped in L41 is
  back ("¿Una tortuga? ¿Qué es eso?", "No. Cuatro. Dos, dos, cuatro.",
  "¡Deténgase donde está! Ya sabes la puntuación, amigo." …); cues with
  Spanish < 60 % of the English length 13 → 2 (the two left are legitimately
  concise); length ratio 1.016 → 1.045; 883 sentence units, 20 s per 748 cues
  (44 cues/s). Remaining model-level slips ("pass the medical" → "pasar el
  médico", "Trade at two") are OPUS-MT limits, no cross-cue context.
  **End-to-end on the real pipeline** (Blade Runner, OpenSubtitles disabled
  through a compose override so only an `.en.srt` existed): `loading
  translation model opus-mt-en-es`, `translated en to es: cues=748
  units=883 kept_source=0 seconds=12.4`, delivered `Blade Runner
  (1982).es.srt`, track `source: translated, autoGenerated: true` (UI shows
  "(auto)"), 748 cues served as VTT. Restored afterwards: override removed,
  test files deleted, the real Spanish subtitle re-delivered from the cache
  (`as-is`, 775 cues). Gotchas: in cmd `set X=` UNSETS a variable (it does
  not empty it) — use a compose override file with `- VAR=`; `docker compose
  run` failed once on the X: volume, `docker run` / `up -d` work. The
  English file used as source is not listed as a track (the sidecar stage
  only returns wanted languages). Not exercised live: chat engines (fake
  server only), the pivot (ko→en→es) and any pair other than en-es.
  Quota after these tests: 15 downloads left today.
- **L43** — T14 design (parent). **Generation stage** (`generate`, state
  `generating`), the last resort: runs only when `sidecar`/`opensubtitles`/
  `translate` left a wanted language uncovered. **Flow:** transcribe the
  film's audio → write `<basename>.<detected>.srt` → for each still-missing
  wanted language, reuse the transcription when `detected == wanted`, else
  translate it with the T13 engine (the OPUS-MT `ko→en→es` pivot already
  exists in `translation/local.py`; a Korean film needs
  `TRANSLATION_PAIRS="en-es ko-en"` at build time). Tracks are
  `source: "generated"`, `autoGenerated: true` (UI shows "(auto)").
  **Transcriber** (`transcribe.py`): faster-whisper **1.2.1** (MIT),
  `vad_filter=True` (Silero V6) so it does not hallucinate over silence;
  audio is decoded by PyAV (no extra ffmpeg step). Capability resolution
  (injectable, pure): `TRANSCRIPTION_DEVICE=auto|cpu|cuda` (auto =
  `ctranslate2.get_cuda_device_count() > 0`); `TRANSCRIPTION_MODEL=
  auto|tiny|base|small|medium|large-v3` (auto = `large-v3` on CUDA, `small`
  on CPU); compute type `int8_float16` on CUDA / `int8` on CPU. The
  ≥ 6 GB-VRAM rule is documented as the GPU default's assumption (the
  reference GTX 1660 Ti has 6 GB; weaker GPUs set `TRANSCRIPTION_MODEL=
  medium|small`). Models are **downloaded at runtime** into
  `STATE_DIR/models` (never baked: the choice depends on capability and
  `large-v3` is ~1.5 GB int8).
  **GPU yield (risk item 4):** the worker shares one GPU with Jellyfin's
  transcoder. The backend Jellyfin client gains `transcodeActive()`:
  `GET /Sessions`, true when any session has
  `PlayState.PlayMethod === "Transcode"` or a session-level
  `TranscodingInfo.TranscodeReasons` non-empty (direct play and remux leave
  both empty, so the common MP4 path never blocks). Exposed as
  `POST /api/internal/playback/transcode-active` → `{transcodeActive}`
  (fail-open `false` on any Jellyfin error). The worker client adds
  `transcode_active()`. The `generate` stage, when the resolved device is
  `cuda` and `TRANSCRIPTION_YIELD=wait` (default): checks once before
  transcribing and returns `retry_after_seconds=300` (`playback is
  transcoding; deferring subtitle generation`) while a transcode is active,
  and re-checks during transcription (throttled to one backend call / 30 s
  via an injectable clock) aborting to a retry if playback starts. CPU
  transcription never yields. `TRANSCRIPTION_YIELD=off` = run the GPU
  anyway (contended). Playback always wins.
  **Packaging:** default image stays **CPU-only** (faster-whisper + the
  ctranslate2 wheel, which already ships CUDA support but needs the NVIDIA
  runtime); GPU is opt-in via `docker-compose.gpu.yml` (worker `gpus:
  all`) + the NVIDIA Container Toolkit + cuBLAS/cuDNN for CUDA 12, matching
  the ARCHITECTURE.md WSL2 caveat. `TRANSCRIPTION=on|off` (default `on`),
  `TRANSCRIPTION_LANGUAGE=auto|<code>`, `TRANSCRIPTION_MAX_SECONDS`
  (default 7200) bound one job. Whisper is the safety net: a broken
  toolchain ends the job `none` with a `detail`, never `failed`.
- **L44** — T14 review + verification. Native review (lineage
  `review-a7918e92b4e7ce24`) returned 3 CRITICAL correction findings:
  R3-iterator-errors (a decoder/CUDA failure while consuming the lazy
  segment iterator escaped as a raw exception → the stage would end `failed`
  instead of `none`) and R3/R4-zero-timeout (`TRANSCRIPTION_MAX_SECONDS=0`
  was mapped back to 7200 instead of disabling the cap). Fixed in `7fa2e4a`;
  the targeted validator approved and the authority burned. The independent
  verifier then found a real blocker the review missed: `transcodeActive()`
  read `PlayState.TranscodeInfo`, a field Jellyfin never exposes — real
  `/Sessions` carries `TranscodingInfo` at the session level plus
  `PlayState.PlayMethod`. The probe was always `false`, so the GPU yield was
  dead code and playback would not win. Fixed in `c2d350c` with regression
  tests for the real payload shape.
- **L45** — T15 design (parent). **Storage service + settings UI** (S6, S8).
  **Settings persistence:** migration v7 `settings(key TEXT PRIMARY KEY, value
  TEXT NOT NULL, updated_at INTEGER)`, a small typed `SettingsStore`.
  User-facing keys (unset → env default): `quality_profile`
  (auto|max|minimal|manual), `subtitle_languages` (comma list),
  `capability_tier` (auto|gpu|cpu), `min_free_gb` (number). Exposed and
  edited via `GET/PUT /api/settings`.
  **Storage service** (`storage.ts`): `GET /api/storage` → `{totalBytes,
  freeBytes, usedBytes, minFreeGb, mediaBytes, torrentsBytes, belowGuard}`;
  `fs.statfs(LIBRARY_DIR)` for the volume plus a TTL-cached recursive size
  walk of `media/` and `torrents/` (the bind mount is slow, so the walk is
  cached, not per-request). **Minimum free space guard:** `MIN_FREE_GB` env
  (default 20) overridable in settings; `POST /api/library/request` refuses
  a new download with `507 {error: 'insufficient_storage'}` when
  `freeBytes < minFreeGb` (checked before the indexer search).
  **Delete item** (`DELETE /api/library/:itemId`, risk item 1): load item
  (404), delete the media file + its movie folder (guarded: the folder must
  be strictly inside `LIBRARY_DIR`, never `LIBRARY_DIR` itself or
  `torrents/`), best-effort `torrent.delete(selectedInfoHash, true)`, then
  delete the row (subtitle tracks cascade). A failed media deletion aborts
  without removing the row; a torrent deletion failure is logged and the row
  is still removed (retention cleans the torrent later).
  **Capability service:** `GET /api/capabilities` → `{tier: 'gpu'|'cpu',
  hardwareTranscode, whisperDevice: 'cuda'|'cpu'|'unknown', tierSource:
  'override'|'auto'}`. tier = `capability_tier` override, else
  `HARDWARE_TRANSCODE ? 'gpu' : 'cpu'`. whisperDevice is worker-reported:
  the worker POSTs `{device}` once at startup to a new internal
  `POST /api/internal/worker/device`, stored in settings.
  **Web UI:** `/settings` route + SettingsScreen (disk usage bar, min-free,
  quality profile, subtitle languages, capability tier display/override), a
  per-item Delete button on the Library screen (with confirm), and a
  Settings button in the TopBar.
- **L46** — T15 review: native review (lineage `review-14c056233228656f`)
  returned 3 CRITICAL findings (saved quality profile ignored, torrent
  orphaned on delete failure) → fixed. The targeted validator then rejected
  the correction once for a real regression (torrent deleted before path
  validation) and the recovered lineage (`review-15f6914ebc35c318` →
  `review-e6c391542cd432ef`) re-flagged the non-atomic delete order twice,
  each time from the opposite side (torrent-first vs media-first) plus a
  `downloadPath` edge. The final order — delete the torrent first (a failure
  aborts with media and row untouched, so the row still references the
  torrent for a retry), then media, then row — is committed (`f418abe`) and
  all suites pass, but the review lineage is left **escalated** by user
  decision (2026-12-01): the operation is inherently non-atomic across three
  systems and the validator does not converge. Delivery remains the user's
  decision under ordinary policy.
- **L47** — T16 executed (docs only, no source change). New
  `docs/INSTALL.md` (requirements, config, first run, VPN, CPU/GPU tiers,
  LAN access, operations, acceptance checklist, troubleshooting) and
  `tools/windows/install-lan-proxy.ps1` (Scheduled Task at logon + restart on
  failure + Private/Domain firewall rule, `-Uninstall`; NSSM alternative in
  the guide). README "Getting started" now points to the guide. **Docs fixed
  to match reality:** the base compose runs qBittorrent WITHOUT a VPN (the
  kill-switch is the `docker-compose.vpn.yml` override, which needs Compose
  v2.24+ for `!reset`); README/env.example had claimed gluetun by default, and
  the README's "keep data inside WSL2" note contradicted the tested setup
  (hardlinks verified on a Windows `X:` bind mount, L17). Verified:
  `docker compose config` for base, +vpn and +vpn+gpu; the PowerShell script
  parses (not executed: it needs admin and changes the firewall). **Owed by
  the user (cannot be done from here):** the acceptance checklist
  (`docs/INSTALL.md` §10) on the Samsung TV, the live VPN kill-switch test
  (needs VPN credentials, deferred since L8), running the installer script,
  and the image build of the worker with faster-whisper (T14).
- **L48** — User (verbatim): "esto porque pasa? Download stalled
  (metadata_timeout) , probe y puedo ver cinema en la tv, pude borrar sin
  problemas una peli, he descargado alguna peli koreana pero quedan en
  metadata_timeout entonces no puedo hacer el proceso de crear subtitutlos,
  deberia existir un log de lo que esta pasando con una peli en movies/{id}
  deberia existir una seccion log y ver cuando se agrego, el comienzo del
  download, encontro sub, sincronizo, encontro solo en ingles y esta
  convirtiendo a es. etc porque pasa que no se si esta pegado o si esta
  haciendo algo el sistema." **Diagnosis (live, T14/T15 stack running):**
  qBittorrent itself is healthy (connected, 363 DHT nodes, 3 other torrents
  downloading). The stalled items are old/niche YTS releases. The app waits
  only 60 s per candidate (`DEFAULT_METADATA_TIMEOUT_MS`, 3 candidates).
  Experiment: re-adding three stalled magnets at once, two went to
  `queuedDL` immediately and one (Haemoo 2014, 0 seeds) sat in `metaDL` for
  the full 7 minutes. qBittorrent has `queueing_enabled=true`,
  `max_active_downloads=3`; two downloads were already active, so the dead
  swarm held the single free slot and the others were queued — a queued
  magnet does not fetch metadata, so the app's `files()` poll never saw a
  file list and timed out. (My experiment loop counted `queuedDL` as
  "metadata received"; that was a false positive, the state proves the
  opposite.) So: part queueing (fixable, T18), part genuinely dead swarms
  (Haemoo: no peers at all). The backend printed nothing about any of it —
  hence the user's second request (T17): there is no per-item trail, so the
  user cannot tell stuck from working.
- **L49** — T16 acceptance, generation test (user: no Korean film without
  subtitles to test with → used a 3-minute English clip of Blade Runner cut
  with ffmpeg inside the worker container, deleted afterwards). Three real
  bugs the fakes could not see: (1) the HF cache under `/app` is not writable
  by the worker user → first model download `Permission denied` (fixed:
  `HF_HOME=/state/huggingface`); (2) pip resolved `av` 19, which dropped the
  `metadata_errors` argument faster-whisper 1.2.1 passes to `av.open()` →
  every transcription failed (fixed: `av==16.1.0`; the image build now decodes
  a generated WAV); both fixed in the Dockerfile/requirements and the worker
  image was rebuilt and restarted (`HF_HOME` and `av 16.1.0` verified inside
  the running container). (3) **Not fixed, T19:** with `language=auto`
  Whisper classified the English clip as German and produced 36 cues of
  confident German gibberish, delivered as an "(auto)" `de` fallback track
  (no `de→es` model exists). Auto-detect only looks at the first 30 s, which
  is often silence or music in a real film. The backend already knows the
  truth: TMDB `original_language` (`ko` for a Korean film). Speed: 45 s for 3 minutes of audio (CPU, `small`, includes the model
  load) = ~0.25× real time, so roughly 30 minutes for a 2 h film.
- **L50** — T18 + T19 executed and deployed (`a8247ae`, `f4c0c0a`; backend
  379, worker 624, web 182 tests; backend/worker images rebuilt, migration 8
  and `TORRENT_METADATA_TIMEOUT_MS=180000` verified inside the running
  containers). **Live generation test** (same 3-min English clip of Blade
  Runner, 45–48 s each): with `originalLanguage=en` the worker transcribed in
  English and delivered a real **Spanish** "(auto)" track via the en→es model
  ("Estamos en 100.000.", "Prepara el examen final."); without an original
  language Whisper again said German at 52% and the stage now REFUSES it
  (`transcription failed: … detected as 'de' with only 52% confidence`) instead
  of delivering gibberish. **Not yet verified live:** the T18 queue behaviour
  against real qBittorrent (needs the user to re-request the stalled films;
  old items have no `original_language` until re-requested).
- **L51** — T17 design (parent), contract for both writers. **Event store
  (backend):** migration v9 `item_events(id INTEGER PK AUTOINCREMENT, item_id
  INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, at INTEGER NOT
  NULL, stage TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'info', message TEXT
  NOT NULL)` + index `(item_id, id)`. `stage` ∈ `request|download|import|
  subtitles`, `level` ∈ `info|warn|error`. New `backend/src/events.ts`:
  `createEvents({db, broadcast?, now?})` → `add(itemId, stage, message,
  level='info')` (message trimmed to 300 chars, ignores an unknown item id,
  keeps only the newest 500 events per item, broadcasts WS `{type:
  'item.event', itemId, event}`) and `list(itemId, limit=200)` oldest→newest.
  `GET /api/library/:itemId/events` (session auth) → `{events:[{id, at, stage,
  level, message}]}`, 404 for an unknown item. **Backend emitters** (one
  short English sentence each, no secrets/api keys/magnets ever): request
  (`Requested` / `Requested again`, `Release picked: <title> (<quality>)` or
  `No release found` warn, `Not enough free space` warn); downloads.ts
  (`Torrent added (attempt N of M)`, `Waiting for metadata`, `Metadata
  received: N files`, `Release rejected: <reason>` warn, `No peers answered in
  <S> s, trying the next release` warn, `Download started`, progress
  milestones 25/50/75 % once each per session, `Waiting in qBittorrent's
  queue`, `Download stalled: <reason>` warn/error, `Download complete`);
  imports.ts (`Importing`, `Imported as <basename> (hardlink|copy)`, `Ready to
  play`, `Import failed: <code>` error); subtitle-jobs.ts: every `progress`
  call → `Subtitles: <state>` + ` — <detail>` when the worker sent one; every
  `result` → `Subtitles ready: es (opensubtitles), en (translated)…` /
  `No subtitles found — <detail>` warn / `Subtitles failed: <error>` error /
  `Retrying in N min — <detail>` when `retryAfterSeconds`. The emitters are
  optional dependencies (absent in old tests → no-op). **Worker (T17b), no
  contract change** (`POST …/progress` already takes `{state, detail ≤ 500}`):
  report a `detail` at the points that matter, through the existing
  `reporter(item_id, state, detail)`: sidecar (`found es` / `no sidecar
  subtitles`), opensubtitles (`hash match found` / `searching by imdb id`,
  per candidate `candidate 1/3: score 0.45, synced with alass, accepted` /
  `rejected (score 0.12)`, `quota exhausted, retry at HH:MM UTC`, `no
  candidates`), translate (`translating en → es (748 cues)` and
  `translated: 748 cues in 14 s`), generate (`transcribing in ko (model small,
  cpu)`, `transcribed: 36 cues`, `language detection not trusted: de 52%`,
  `waiting: playback is transcoding`). Pipeline also reports `<stage> found
  nothing` when a stage ends empty. Never include credentials, tokens or file
  system paths beyond the basename. **Web (T17a):** an "Activity" section on
  the movie page (`/movie/:tmdbId`, only when the movie is tracked in the
  library) listing events newest-first with time (`HH:MM:SS`), a level color
  and the message; loads `GET …/events`, refreshes by WebSocket `item.event`
  if the app already has a WS client, otherwise by polling every 5 s while the
  item is not terminal (`ready` + subtitles `ready|none|failed`, or media
  `failed|stalled|rejected|no-torrent-found`). Pure helpers (formatting,
  terminal check) unit-tested. Pointer-first, no new dependency.
- **L52** — T17 executed by two parallel writers against L51 (T17a backend+web
  `f69fbc8`, T17b worker `a27055f`); verified by the parent: backend 416 / web
  198 / worker 649 tests, both typechecks, `vite build`. One wording fix by
  the parent (`synced with as-is` → `already in sync`, and a rejected unsynced
  candidate no longer claims to be "in sync"). Deployed: migration 9 and the
  `item_events` table verified in the running backend, `GET
  /api/library/:id/events` answers 401 without a session. Known, accepted:
  the log only records events from now on (older items start empty); the
  web polls every 5 s because the app has no WebSocket client (`item.event` is
  already broadcast for one); a stage may log two `Subtitles: <state>` lines
  (it already re-reported its own state); an empty sidecar/opensubtitles
  stage logs both its own line and `<stage> found nothing`. **Owed (live):**
  watch a real download + subtitle run in the Activity section, and the T18
  queue behaviour on the stalled Korean films.
- **L53** — User (verbatim): "la peli movie/1404791 me dice que esta
  descargada y lista para ver, pero en watch sale esto: Playback failed
  (not_found). y veo bn el cuadro d activity, deberia estar oculto como un
  acordion y si lo abro me muestra el log, no siempre lo voy a querer ver. y
  he notado que todo los cambios no son reactivos, tengo q hacer F5 para ver
  algun cambio si el worker hace algo cambio algo el frontend no se entera no
  hay una logica de push notify o como se dice? los estado paso lo mismo le
  doy download dice no cambian hasta recargar la pagina". **Diagnosis
  (live):** (1) `not_found` came from the backend's Jellyfin lookup:
  `findMovieByTmdbId` searched Jellyfin by the app's TMDB title ("Las malditas
  (Dollhouse)") but Jellyfin names the same movie "Dollhouse" from its own
  metadata, so the search found nothing although the item exists with
  `Tmdb=1404791` (listed it directly; `anyProviderIdEquals` is ignored by this
  Jellyfin). Fix: list the movies with ProviderIds and match the id locally.
  (2) The activity log of that item showed the cause of the "ready but
  stalled" confusion: the page was stale, the user pressed Download on a movie
  that was already ready, `POST /request` reset it to `searching`, the retry
  found no peers and marked a playable movie `stalled`. Fix: a request for an
  item that is `ready|downloading|importing` is ignored (logged as "Request
  ignored: already ready"). The wrongly stalled item 18 was repaired in the DB
  (file present, subtitles ready → `ready`). (3) No push: the app had no
  WebSocket client. The store now reports every write (`createLibrary
  onChange`) and the hub broadcasts `item.changed {itemId, kind}`; the web has
  a shared reconnecting `/ws` client (`lib/live.ts`) and `useAsync` can refetch
  silently on a live bump, used by the Library and Detail screens and the
  Activity log, which is now a collapsed accordion that loads only when
  opened (30 s poll as a safety net). Backend 420 / web 202 tests.
- **L54** — Live updates: the WebSocket push never worked in production — the
  `/ws` route handler crashed with `socket.close is not a function` because
  @fastify/websocket hands it `(request, reply)` instead of `(socket, req)`,
  so the upgrade was never hijacked and every page still needed an F5. Fixed
  the handler to detect the ws socket defensively (no crash), and — the real
  resilience — the client now polls every 5 s as a fallback (lib/live.ts
  `useLiveVersion` gained a timer, the ActivityLog dropped its separate poll),
  so states and the open Activity log refresh by themselves even without a
  working push. The Activity accordion stays closed by default and loads only
  when opened. Backend 420 / web 201 tests. **Owed:** a real end-to-end WS
  upgrade fix for @fastify/websocket (deferred; polling covers it), and
  re-verifying the 5 s refresh on the TV.
- **L55** — TV cache + `/ws` hang. The TV kept serving a stale bundle because
  its browser cached the old `index.html`; fixed by serving the HTML shell
  with `Cache-Control: no-store` (the history fallback too) while the hashed
  `assets/*` files stay `immutable` (`099a753`). Also a plain GET `/ws` used to
  hang (curl `000`); it now answers 404 (`99aa672`). Verified live: `/` sends
  `no-store`, `/ws` → 404, `/api/health` → 200. User confirmed the TV is up to
  date after a refresh. The WebSocket push itself remains deferred (client
  polls every 5 s, which covers it).
- **L56** — Phase 1 closed (user: "yo creo q esta bn para cerrar"). Every
  implementation task T1–T19 (plus the added T17/T18/T19) is done and verified;
  T10f is superseded by T9d (direct play for MP4) and T16 is accepted with the
  VPN kill-switch left optional. All commits are on `feature/cinema-phase1` and
  **not pushed** — push/PR/merge remain the user's decision under ordinary
  repository policy.

- **L57** — Post-phase-1 request: "es posible agregar el trailer en la vista de
  detalle de la peli?" → "un embed en modal tipo imdb, un solo trailer si el
  principal". Labelled **S20** in code comments. Backend: `movieDetails` now
  appends `videos` (`include_video_language=<ui>,en,null`) and exposes
  `trailerKey` (first official YouTube `Trailer`, else first unofficial, id
  validated against `[A-Za-z0-9_-]{6,20}`; `null` otherwise). Web:
  `trailerEmbedUrl` + `TrailerDialog` (youtube-nocookie iframe, close by
  backdrop/Esc/Backspace/button, close button focused on open) and a "▶
  Trailer" button on the detail actions. The existing
  `append_to_response` assertion changed deliberately to `credits,videos`.
  Not verified: playback inside the Samsung Tizen browser (iframe focus under
  the pointer remote) — check on the TV.

### L54 — Stalled downloads retry themselves (user request)

Question: does the worker retry a movie left undownloaded for lack of seeds,
or only a click on Download? Finding: only the click — nothing re-ran
`stalled` / `failed` / `no-torrent-found` items (the worker is not involved in
downloads). User decision: retry every hour, because seeders are often online
only at night in another timezone, like a torrent client that keeps a dead
torrent for days. Implemented as the feature
[stalled-auto-retry](stalled-auto-retry.md) (migration v15, `auto-retry.ts`,
`STALLED_RETRY_INTERVAL_MINUTES` / `STALLED_RETRY_MAX_DAYS`).

