# Cinema — Architecture (Phase 1: Web)

Self-hosted, Netflix-style web app for browsing, downloading and watching
movies via torrents, with automatic subtitle synchronization, translation and
generation.

**Phase 1 delivery target: 100% web.** The app is served from a home PC and
opened in the Smart TV's built-in browser. No TV app installation, no third-
party TV apps. The same frontend can be re-packaged later (Tizen `.wgt`) if a
home-screen icon is ever wanted; that is explicitly out of scope for phase 1.

> **Legal notice.** This project is a tool. Users are responsible for
> complying with the copyright law of their jurisdiction and for only
> downloading content they have the right to obtain. The README must carry
> this disclaimer and the TMDB attribution required by the TMDB API terms.

## Route: Hybrid

A custom web UI and orchestration backend, with proven engines doing the
heavy lifting underneath:

- **Jellyfin** — playback engine (probe, remux, transcode to HLS). We do not
  reinvent the media server.
- **qBittorrent** — torrent client, driven through its Web API.
- **Prowlarr** — indexer aggregation (Torznab, public + private).
- **gluetun** — VPN tunnel; qBittorrent's only route to the internet.
- **Subtitle worker** — Python service running alass, ffsubsync,
  faster-whisper and the translation step.

Rationale: the differentiating value (catalog UX, on-demand download flow,
subtitle pipeline for poorly-subtitled content such as Korean cinema) is
custom; the commodity parts (codec negotiation, transcoding, torrent engine,
indexer plumbing, VPN) are assembled.

## System overview

```
                 ┌──────────────────────────────────┐
                 │          Smart TV browser         │
                 │  talks ONLY to the Cinema Backend │
                 └────────────────┬─────────────────┘
                                  │ LAN, HTTP :8082 (only exposed port; configurable)
   ┌──────────────────────────────┴───────────────────────────────┐
   │                     HOME SERVER (Docker)                      │
   │                                                              │
   │  ┌────────────────────────────────────────────────────────┐  │
   │  │ Cinema Backend (Node.js)                                │  │
   │  │  serves SPA · API · WebSocket · auth                    │  │
   │  │  proxies HLS from Jellyfin · serves WebVTT subtitles    │  │
   │  └──┬──────────────┬──────────────┬──────────────┬────────┘  │
   │     │ internal     │ internal     │ internal     │ job queue │
   │  ┌──▼──────┐  ┌────▼──────┐  ┌────▼─────┐  ┌─────▼────────┐  │
   │  │Jellyfin │  │qBittorrent│  │ Prowlarr │  │Subtitle worker│ │
   │  │ (GPU)   │  │ via       │  │          │  │ Python (GPU)  │ │
   │  └──┬──────┘  │ gluetun   │  └──────────┘  └─────┬────────┘  │
   │     │         └────┬──────┘                      │           │
   │     │              │ downloads/                   │           │
   │  ┌──▼──────────────▼──────────────────────────────▼────────┐ │
   │  │ /data  (ONE volume, so hardlinks work)                  │ │
   │  │   torrents/<release name>/...        ← qBittorrent      │ │
   │  │   media/movies/Hope (2026) [tmdbid-N]/                  │ │
   │  │       Hope (2026).mkv   ← hardlink created by import    │ │
   │  │       Hope (2026).es.srt                                │ │
   │  └─────────────────────────────────────────────────────────┘ │
   └──────────────────────────────────────────────────────────────┘
        Internet: TMDB · OpenSubtitles/subdl · indexers (via Prowlarr)
                  torrent swarms (ONLY through gluetun VPN)
```

Only the Cinema Backend port is published. Jellyfin, qBittorrent, Prowlarr
and the worker live on the internal Docker network.

## Components

### 1. Frontend SPA (served by the Cinema Backend)

**Pointer-first UI**, designed for a TV remote driving a mouse-like cursor:
large hit targets, hover = focus highlight, click = select, rows scrolled
with the wheel events the browser generates at screen edges. Arrow-key
handling is kept as a progressive enhancement (PC keyboards, phase-2 native
clients), never as the only way to navigate.

**Validated on the reference TV** (`tools/tv-probe`, Samsung 2025,
Tizen 9.0, SamsungBrowser 8.0 / Chrome 120, remote TM2350E):

- the remote's arrows move a **pointer**; **zero key events** reach the
  page. Clicks (`mousedown/mouseup/click`) and `wheel` events do;
- modern JS works (async/await, optional chaining, fetch, WebSocket); a
  current build target (≈ Chrome 120) is fine for this TV — older TVs may
  need a lower target, so keep the target configurable;
- MSE reports support for H.264 (High 5.1), **HEVC Main and Main10**, AV1,
  VP9, AAC, **AC3 and E-AC3**, Opus; `video/x-matroska` is not playable.
  Consequence: on this TV most releases (H.264 *or* HEVC, AAC/AC3) can be
  **remuxed** to fMP4 HLS without video transcode; only DTS/TrueHD audio
  needs an audio transcode. `isTypeSupported` is a claim, not proof:
  confirm with real HEVC 10-bit playback before relying on it.
- viewport 1536×749 CSS px (devicePixelRatio 1.25 on a 1080p panel):
  design for that size, not 1920×1080.

Screens:

- **Dashboard** — "New on digital" (TMDB discover with
  `with_release_type=4`, i.e. digital releases — this is what actually
  exists on indexers; theatrical "now playing" would surface mostly cams),
  trending, and the user's library.
- **Browse** — genre, origin country, year range, one actor/actress, one
  director, or a title search; active filters are removable chips. Every
  filter *and the page* lives in the `/browse` query string (`genreId`,
  `originCountry`, `yearFrom`, `yearTo`, `cast`, `director`, `q`, `page`; a
  person travels as `<tmdbId>:<name>`), so opening a movie and pressing
  Back returns to the same filtered page instead of page 1.
  - `GET /api/catalog/movies?genreId&originCountry&yearFrom&yearTo&castId&directorId&page`
    → TMDB `/discover/movie` (`with_genres`, `with_origin_country`,
    `primary_release_date.gte=YYYY-01-01` / `primary_release_date.lte=YYYY-12-31`,
    `with_cast`, `with_crew`). Years must be 4-digit and `yearFrom <= yearTo`,
    person ids positive integers; anything else is a `400 invalid_request`
    without calling TMDB.
  - `GET /api/catalog/people?q=` → TMDB `/search/person`, for the cast and
    director typeaheads; returns `{ results: [{ id, name,
    knownForDepartment, profilePath }] }`.
  - Every card carries the **library toggle** (S6): `+` with the accessible
    name `Add <title> to library` when the movie is not in the library, `✓`
    with `Remove <title> from library` when it is (`aria-pressed` says which).
    Adding only latches the movie into the library — it never searches or
    downloads — and the cards of movies in the library also show the **In
    library** pill. Removing opens the same choice dialog the Library uses
    (S7). The toggle never sits inside the card's own button: nested buttons
    are invalid and the TV remote would have no way to pick one.
  - A movie marked watched (S19) carries an **eye pill** (`Watched`) on its
    poster; the ids come from `GET /api/library/watched`, so the mark is shown
    for movies that are not in the library too.

  **Phase 1 lists movies only**; series appear in phase 1.5.
- **Detail** — metadata + "Available to download". Availability is checked
  **only here, on demand**, never for every card in a list: indexers
  rate-limit and ban aggressive clients. The hint counts the releases a normal
  *Download* could fetch (`autoPickPool`, so only what the id indexers know
  when they know anything — L6), never the text-only extras. The screen shows
  the original title
  when it differs from the displayed one, the runtime, the top billed cast
  (10, lead first; each one opens `/browse?cast=<id>:<name>`) and the crew
  members with job `Director` (→ `/browse?director=<id>:<name>`), plus the
  synopsis collapsed to three lines behind a *Show more* toggle. There is no
  "‹ Browse" button: the top menu and the browser Back already go back to the
  filtered page (S9).
  - The **+ / ✓ library toggle** of the Browse cards is here too (S6), so a
    movie can join the library without being downloaded; removing it opens
    the S7 dialog.
  - `GET /api/catalog/movie/{tmdbId}` → TMDB `/movie/{id}` with
    `append_to_response=credits,videos`, so cast, directors and trailers
    arrive in the same request. The payload is the list row plus
    `originalTitle`, `runtime` (minutes or `null`),
    `cast: [{ id, name, character, profilePath, order }]` (capped at 10,
    ascending `order`), `directors: [{ id, name }]` and `trailerKey` (S20):
    the YouTube id of the main trailer — first official `Trailer` on YouTube,
    else the first unofficial one, `null` when none. Videos are requested in
    the UI language plus English (`include_video_language`). The detail
    screen shows a **▶ Trailer** button only when `trailerKey` is set; it opens
    a modal with a `youtube-nocookie.com` embed (closed by backdrop, Esc,
    Backspace or the ✕ button). The embed needs internet access from the
    browser; nothing else depends on it.
  - **Advanced download** (S1): on a movie that is not playable yet a regular
    *Advanced download* button sits next to *Download* and opens a picker with
    every release the indexers found — the quality label (`1080p WEB-DL
    H.265`), the size, the seeders, the language tags read from the name, the
    release name small and truncated — so the user downloads the release they
    choose instead of the automatic pick. The classic case is exactly this:
    the default 1080p carries only English audio while the 720p has the
    original Korean track. The row marked *Recommended* is what the plain
    *Download* takes — the same rule (`pickAutoRelease`), so it is the
    id-indexer release even when a text-only hit scores higher (L6); releases
    the profile would always reject are listed with
    a muted "not eligible for your profile" note so they can still be chosen.
    The dialog reuses the remove dialog's markup (`scrim`/`dialog`/`rmopts`),
    so it needs no per-theme rules of its own: a `fieldset` with native radios
    keeps it keyboard accessible and every row is a large hit target.
    - `GET /api/library/releases?tmdbId=` → `{ releases: [{ id, name,
      resolution, source, codec, bitDepth, audio, sizeBytes, seeders, leechers,
      languages, recommended, current, eligible, rejectedReason }] }`, best
      first by the item's saved (else default) quality profile, with the
      automatic pick flagged. `id` is the only handle: the lowercase info
      hash. Magnet urls, Prowlarr proxy urls and api keys never appear in the
      payload.
    - `current: true` (T2) marks the release the movie's file on disk came
      from — the item of that TMDB id exists, has a `filePath` and its stored
      `selectedInfoHash` matches the row's id, case-insensitively — so the
      picker of a playable movie can label it *Current* and refuse to
      download it again. A movie without a file flags nothing: the hash a
      failed attempt stored is not a current release, so that row stays
      chooseable for the retry.
    - `POST /api/library/request` accepts that `id` as `releaseId`: the backend
      resolves the magnet itself from a fresh (short-cached) indexer search,
      never from the body, and answers `404 release_not_found` — changing
      nothing — for an id it no longer knows. Free-space guard and the no-op on
      `ready`/`downloading`/`importing` items are unchanged, and a request
      without `releaseId` behaves exactly as before.
    - **Switching while downloading:** a `releaseId` other than the current
      one on a `downloading` item stops the torrent in qBittorrent (files
      recorded in `kept_entries`), remembers it in `previous_releases` (hash,
      title, quality, fraction) and starts the chosen release. Nothing changes
      on an unknown id, low space, an indexer failure, a torrent that cannot be
      stopped (`502 torrent_pause_failed`), another change of the same download
      in flight (`409 download_busy`) or a download that completed meanwhile.
    - **Previous releases:** `GET /api/library/releases` lists them first
      (`previous: true`, `fraction`), merged by hash with the indexers' rows
      and offered when no indexer lists them or the search fails. Choosing one
      resumes its torrent, without peers, or adds it again if it is gone.
  - **Replace the current version** (S1, T2): on a movie that is already
    playable a regular *Choose another version* button sits next to *Look for a
    better version* and opens the same picker, in replace mode: the copy says
    the current file stays playable until the new one is downloaded and that
    subtitles are kept and re-synced, the row flagged `current` shows a
    *Current* pill and cannot be chosen, a lower resolution is allowed (with a
    muted "lower resolution than your current file" note) and the confirm
    button reads *Replace with this release*. This is how the user takes the
    720p that carries the original audio over the 1080p they already have; the
    detail screen then shows the same upgrading label and progress bar the
    better-version flow uses.
    - `POST /api/library/:itemId/upgrade { releaseId }` starts the same
      upgrade run (the `upgrade_*` fields, `startUpgrade`, the same atomic
      claim, the free-space guard, `ready`-only, archived items refused) with
      exactly that release. The search includes the releases the profile
      rejects and the **strictly-better filter is skipped on purpose**: a
      lower resolution is the point. The magnet is resolved server-side from
      the id, never accepted from the client. An unknown id answers
      `404 release_not_found` and the release the file came from answers
      `409 already_current` (both change nothing); without a `releaseId` the
      better-version search is byte-identical to before. The activity log says
      `Chosen version: <title> (<quality>)` instead of "Better version found".
- **Library** — items with independent media and subtitle status, play
  button as soon as the media is ready. **Membership is independent of the
  download** (S6): a movie added from Browse or Detail is listed with a
  `Not downloaded` pill and a *Download* action that runs the normal request
  path; `POST /api/library/request` still adds *and* downloads, unchanged.
  Each card shows the movie's TMDB
  poster (S5) with a text placeholder when TMDB has none, and the two state
  machines as **separate pills** — media (`Ready`, `Downloading`, `Download
  stalled`, `No release found`…) and subtitles (`Subtitles ready`,
  `Generating subtitles`…) — each with an icon, so a state is never conveyed
  by colour alone (S3). A downloading item also shows a progress bar with
  percent, downloaded/total size and the time left when qBittorrent knows it
  (S2). The bar stays when the peers go away or the run gives up, naming the
  release the data belongs to.
  - `POST /api/library/items` `{ tmdbId }` → adds the movie to the library
    with media state `not-downloaded` and subtitle state `none`; the poster,
    title, year, IMDb id and original language come from the same TMDB
    `movieDetails` the request uses. Adding a movie that is already there is
    a no-op (no TMDB call, same item).
  - `GET /api/library/items` → `{ items }`, each item carrying the stored
    fields plus `posterPath` (the TMDB `poster_path`, persisted at request
    time; items created before that column are backfilled lazily on this
    list, best effort — a TMDB failure only leaves the placeholder) and
    `progress: { fraction, downloadedBytes, totalBytes, etaSeconds } | null`,
    live while the media state is `downloading`. In every other unfinished
    state it is the most complete partial download (`items.partial_*`), with
    `savedFrom` naming its release; `null` when there is none, and always
    once the item is `importing` / `ready`.
    **Archived items are never listed.** `upgrade: { state, quality,
    progress } | null` reports the better-version run (S8); its `progress` is
    non-null only while that run is `downloading`.
  - Watched (S19): `GET /api/library/watched` → `{ tmdbIds }`;
    `POST /api/library/watched { tmdbId }` → `{ tmdbId, watchedAt }`
    (idempotent: a repeat keeps the first timestamp);
    `DELETE /api/library/watched/:tmdbId` → `204`, also when the movie was not
    marked. The mark is keyed by the TMDB movie, so Browse can show it for a
    movie that was never downloaded and it survives the item leaving the
    library.
  - `GET /api/library/:itemId/removal` → `{ preview: { video: { sizeBytes } |
    null, tracks: [{ id, language, source, autoGenerated, kind, sizeBytes }]
    } }`, the data the remove dialog needs: `kind` is `downloaded` for
    `sidecar`/`opensubtitles`/`subdl` tracks and `ai` for
    `translated`/`generated` (or `autoGenerated`) ones. Paths never leave the
    backend and a missing file only reports `sizeBytes: null`.
  - `DELETE /api/library/:itemId` with an optional body
    `{ deleteVideo, deleteDownloadedSubtitles, deleteAiSubtitles }`: absent
    options still mean *delete everything* (the T15 behaviour, `204`), and so
    does selecting every group or leaving nothing to keep. Any other
    combination deletes the selected files individually — each path through
    `resolveLibraryPath` and confined to `<LIBRARY_DIR>/media/movies/<folder>/`
    — stops the torrent only when the video is deleted, and **archives** the
    item: it answers `200` with the archived item, which leaves the Library
    listing and the Dashboard counts but keeps its row, its kept files and
    its kept subtitle tracks. Archived rows are skipped by the subtitle-job
    claim, so no worker ever sees them. A selected track whose file has
    vanished counts as already deleted (its row is dropped and no file is
    touched) while a path that escapes the library or the movie folder is
    still `400 invalid_path`; deleting every track while keeping the video
    resets the subtitle state to `none`. A better-version run still in flight
    is dropped here (its torrent is removed) because an archived item is never
    polled and would never import it.
  - **Archive representation**: `items.archived_at` (epoch ms, `NULL` for a
    listed item) plus `subtitles.kept = 1` on every track the user chose to
    keep. Re-adding the movie (`POST /api/library/items` or a new request)
    clears `archived_at` on the existing row, so nothing has to be created
    again; the claim hands the worker only the target languages that no kept
    track already covers, and marks the item `ready` right away when the kept
    tracks cover them all. A kept track is also never pruned by a worker
    result that does not mention it (L25): its file is on disk on purpose.
  - The live progress snapshot is **in memory** in the download orchestrator:
    a DB write per poll tick would buy nothing. It is stored on the item only
    at the 25/50/75 % milestones and when its peers go away. It is the same
    measurement the `/ws` `item.progress` event carries, so the 5 s library
    poll draws the bar even when the WebSocket channel misses events.
- **Player** — `hls.js` (native HLS where available) consuming the HLS
  stream proxied by the backend; subtitle tracks loaded as WebVTT from the
  backend; offset correction (±0.5 s steps) persisted per file. **Audio track
  selector** (S2): the overlay's *Audio* button (next to CC) lists the audio
  streams Jellyfin reports — label, language, codec and channels — and
  switching one re-negotiates the stream with Jellyfin's `AudioStreamIndex`,
  swapping the source and resuming at the same position with the same
  play/pause state and volume; the picture and the subtitles keep their own
  timeline, so cue timing and the seek bar are unaffected. The choice is
  remembered per movie (one `localStorage` key each, guarded) with the track's
  identity, because a new sidecar subtitle shifts Jellyfin's indexes, and a
  remembered index the file no longer has falls back to the default. A
  single-track file hides the control. *Back* reads the library item once to
  resolve its TMDB id and returns to `/movie/{tmdbId}` (there is no Library
  button, the top menu has Library).
- **Settings** — disk usage, minimum free space, quality profile, subtitle
  languages, capability tier, and the **Appearance** section (S1) with one
  card per theme (label, description, live preview).

### Themes (S1, T10)

Two themes ship today — `classic` (the default: dark indigo with blue, cyan
and violet accents) and `videoclub` — and the design is *N themes*, not two.

- **One registry**: `web/src/lib/themes.ts` lists `{ id, label, description }`
  and owns `resolveTheme`/`themeById`/`applyTheme`. Adding an N-th theme is
  one entry there plus one `[data-theme='<id>']` block in
  `web/src/themes.css` (and its artwork, imported from
  `web/src/assets/themes/` so Vite emits a hashed, immutable asset). Nothing
  else knows the list: the Settings cards and the startup apply both read it.
- **Where the theme lives**: `data-theme="…"` on `<html>`. `styles.css` stays
the classic baseline (it defines the classic tokens), so the default theme
  renders exactly as before; `themes.css` adds the tokens the themed
  components read (`--panel`, `--input-bg`, `--card-bg`, `--font-display`…)
  and the per-theme component rules, all keyed on the attribute.
- **Source of truth**: the stored setting (`ui_theme`), not the browser. A
  successful pick does `activateTheme(...)` first (instant restyle) and then
  `PUT /api/settings { uiTheme }`; a failed save returns to the last saved
  theme. The new value is applied on every device at its next load or refresh.
- **No flash on reload (TV)**: `main.tsx` applies the value mirrored in
  `localStorage` (`cinema.theme`) *before* React renders, and the login screen
  uses it; once there is a session, `App` reads `/api/settings` and
  reconciles. Every storage access is best-effort, so a TV that blocks
  `localStorage` still gets the server theme.
- **Backgrounds**: the artwork is a fixed `body::before` layer (`position:
  fixed`, `background-size: cover`) with a dark scrim on top, never
  `background-attachment: fixed` (unreliable on TV browsers). Panels and
  dialogs stay opaque enough on their own, so text keeps WCAG AA contrast
  over any artwork; motion is limited to a border transition under
  `prefers-reduced-motion: no-preference`.

### 2. Cinema Backend (own code — Node.js)

The orchestrator and the **only** component the client talks to.

- **Auth** — single admin password (phase 1) with session cookie; all API,
  stream and subtitle routes require it. Prevents anyone on the LAN (or the
  internet, if a user port-forwards) from triggering downloads.
- **TMDB service** — proxy + cache for catalog and metadata.
- **Library database (SQLite)** — every item has **two independent state
  machines**, so subtitles never block playback:
  - media: `requested → searching → downloading → importing → ready`
    (plus `not-downloaded` for a movie that is only in the library, and
    `no-torrent-found`, `stalled`, `rejected`, `failed`; the last three
    but `rejected` are retried automatically, see the torrent service)
  - subtitles: `pending → searching → syncing → translating → generating →
    ready` (plus `none`, `failed`); stages are skipped when not needed.
  - a **better-version run** (S8) is its own small state machine on the item —
    `upgrade_state: searching → downloading → importing → NULL` — and never
    touches the media state: the movie stays watchable while the new release
    downloads, which is also why re-requesting a `ready` item stays a no-op.
  - an item with `archived_at` set has left the library (S7): its row, its
    kept tracks and the files it kept stay, but it is not listed, not
    counted and never handed to the subtitle worker.
  - `watched(tmdb_id, watched_at)` (S19) is a separate table keyed by the TMDB
    movie, not by the item, so it outlives the library row.
- **Indexer service** — Prowlarr search; returns candidates with seeders,
  size, codecs, source group. One search = **every term is its own Prowlarr
  request** (at most four in flight): the `imdbid:` / `tmdbid:` queries plus
  one text query per distinct title. The ids only reach the indexers that
  support a movie id search (YTS, RuTor); Prowlarr's 80+ public text-only ones
  (The Pirate Bay, 1337x, LimeTorrents…) answer nothing but a title. The three
  title variants are the localized one, TMDB's `original_title` and the
  English title (`/movie/{id}?language=en-US`, its own cached call — no
  English title, or TMDB failing there, only drops that term); they are
  sanitized, deduplicated case-insensitively and empty ones are skipped. An id
  term that finds nothing is **not** an error, and a failing term never
  discards the others: only when every term failed does the route answer
  502/503 as before.

  The result sets are **merged**: the same info hash arriving from several
  indexers is one candidate (an id-term copy wins, else the healthier swarm),
  and hash-less candidates dedupe by indexer + name. Each candidate also
  remembers **which kind of term found it** (`found: 'id' | 'text'`; a torrent
  both sets returned counts as `id`), and that field is internal — it never
  appears in an API response. **A release only the text search found has to
  prove itself by its name**: it must carry the movie's year ±1 (a text hit
  with no year is dropped) **and** its parsed title must equal one of the names
  the movie is known by, both sides normalised (Unicode NFD, diacritics
  stripped, lowercased, every run of non letter/digit collapsed to one space,
  so Hangul and CJK titles survive whole) and tolerant of a leading article
  (`the`, `el`, `la`, `los`, `las`, `le`, `les`, `un`, `una`) on either side, so
  `Matrix` meets `The Matrix`. The year alone cannot identify a movie: The
  Matrix, The Matrix Reloaded and The Matrix Revolutions are all 1999 releases
  (live evidence L6). A release found by an id term keeps exactly the old
  rules (Prowlarr's ids are authoritative; a year more than one apart is the
  fallback for indexers that send none). The merged, score-sorted list is
  cached for 2 minutes keyed by the whole request — title variants included,
  and the rejected list is a separate entry — so repeated screens cost one
  round of requests. The release-name parser also
  reads the language tags the name carries (`MULTi`, `DUAL`, `KOREAN`/`KOR`,
  `LATINO`, `PT-BR`…) as readable labels; they are **display only** — ranking,
  the automatic pick and the better-version comparison never look at them — and
  the same search can optionally return the releases the always-reject rules
  drop, flagged with a reason, which is what feeds the release picker (S1);
  that picker also shows the indexer each release came from (name only — never
  a magnet, a proxy url or a key).

  **How to add another source:** add the indexer in Prowlarr
  (*Indexers → Add*). Nothing to configure in Cinema and no restart: the next
  search picks it up (the per-search cache lives 2 minutes), because every
  configured indexer is queried through Prowlarr — id-capable ones by
  `imdbid:`/`tmdbid:`, text-only ones by the movie's titles.

  **Which release the automatic pick takes** (`autoPickPool` +
  `pickAutoRelease`, L6) is one rule everywhere: the request flow without a
  `releaseId`, the availability hint, the download fallback chain, the
  better-version search and the picker's *Recommended* row all walk the
  **id-found candidates** when at least one of them is eligible, and fall back
  to every candidate only when no id-term hit exists. Adding a text-only
  indexer must never change what a normal Download fetches for a movie the id
  indexers already know — live evidence L6 moved The Matrix from its YTS BRRip
  to a 7.6 GB text-only WEB-DL — while a movie only The Pirate Bay has still
  downloads. The picker keeps listing every release (rejected ones included),
  so a text-only hit can always be chosen by hand. The search query itself is
  built in one place (`searchQueryFor`) and shared by the library routes and
  the download fallback chain, so a retry after a dead torrent searches exactly
  what the first attempt searched, title variants included — the fallback
  chain's TMDB client is injected (`DownloadsOptions.tmdb`).
- **Torrent service** — qBittorrent Web API:
  - **pre-download safety check:** add the magnet paused, wait for
    metadata, inspect the file list; reject (state `rejected`, try the next
    candidate) if there is no main video file, or if it contains
    executables (`.exe`, `.lnk`, `.bat`, `.scr`…) or password-protected
    archives. New releases attract fakes.
  - **stall handling:** no data for `TORRENT_STALL_TIMEOUT_MS`, counted from
    the last data received → try the next candidate (bounded), then
    `stalled`. While qBittorrent checks files already on disk its `progress`
    is the check's, so it is neither shown nor taken for a finished download.
  - **chosen release** (*Advanced download*, `items.selected_manual`): never
    falls back. Without peers the torrent stays in qBittorrent and the run
    keeps waiting, with no time limit and across restarts, until it downloads,
    the movie is removed or the user requests another release while it is
    still `searching` (which replaces the live run, automatic or chosen). An
    unsafe payload is still `rejected`. A chosen *replacement* of a playable
    file (`items.upgrade_manual`) does not fall back either, but keeps the
    timeouts: it ends and the current file stays.
  - **automatic retry:** `stalled`, `no-torrent-found` and `failed` are not
    final. A sweep (every minute, `auto-retry.ts`) schedules each such item
    `STALLED_RETRY_INTERVAL_MINUTES` (default 60) after it gave up
    (`items.media_retry_at`) and retries it once due: the item goes back to
    `searching` and the normal download flow runs, trying the stored
    release first (a dead swarm may have come back, e.g. a seeder online only
    at night) and then the usual fallbacks. It gives up after
    `STALLED_RETRY_MAX_DAYS` (default 7, counted from the first scheduled
    retry, `items.media_retry_since`); `0` disables the cap and an interval
    of `0` disables the feature. `rejected` (unsafe payload) is never
    retried. The window ends when the item reaches `importing` / `ready`
    and restarts on a manual request. An automatic run logs one
    `Automatic retry` line plus its outcome instead of the per-attempt
    chatter, and `startDownload` ignores a second start while a run is live.
  - progress is broadcast to the frontend over the WebSocket channel and
    kept as the latest per-item snapshot the library API serves (S2). The
    snapshot of a media download may carry `waiting`: `peers` (`stalledDL`
    without new data for 60 s) or `queued` (`queuedDL`). The UI shows it
    instead of "Downloading"; it is never stored. The release name appears
    under the bar on the detail page only, not on library cards.
- **Import service** — on completion: pick the main video (largest video
  file, ignore `sample`, extras), **hardlink** it into
  `media/movies/<Title> (<Year>) [tmdbid-<id>]/<Title> (<Year>).<ext>`
  (a torrent without a root folder reports `torrents/` itself, so only its own
  file list is considered, and the import fails with `files_unknown` when that
  cannot be read; the `tmdbid` tag forces a correct Jellyfin match; the
  hardlink lets the
  torrent keep seeding without duplicating disk space), then trigger a
  Jellyfin library scan via API and **poll** until the item appears.
  Media state becomes `ready`; the subtitle job is enqueued.
  - **better version swap (S8):** an upgrade import links the new video into
    the *same* movie folder and only then removes the old file (same name →
    link beside it and rename over it, so the path is never missing), moves
    the upgrade fields into the item, keeps the subtitle tracks (the item goes
    back to `subtitleState: pending`, so the pipeline re-validates sync
    against the new timing) and finally deletes the old torrent. A failure at
    any point leaves the old file, its torrent and the item untouched.
- **Playback service**
  - the frontend reports its capabilities
    (`MediaSource.isTypeSupported(...)`, `canPlayType(...)` for H.264
    profiles/levels, HEVC, AAC, AC3…);
  - the backend builds a Jellyfin **DeviceProfile** from them and calls
    `PlaybackInfo`, so Jellyfin decides remux vs transcode for *this* TV;
  - **audio tracks** (S2): the negotiation answers the file's audio streams
    (`MediaSources[0].MediaStreams` where `Type = Audio`) as
    `audioTracks: [{ index, language, label, codec, channels, isDefault }]`
    plus the `selectedAudioIndex` it negotiated (Jellyfin's default stream
    unless one was requested). The label is Jellyfin's own title/display title
    or the language name, never a path. `POST /api/playback/:itemId/start`
    accepts an optional `audioStreamIndex`: a non-negative integer that must
    be one of those indexes (`400 invalid_request` otherwise) which is passed
    to `PlaybackInfo` as Jellyfin's `AudioStreamIndex`, so the HLS session
    plays that track. A non-default choice **forces HLS** — a progressive
    `<video src>` of a multi-audio MP4 always plays the file's default track —
    and the proxied URL always names the requested index, replacing any other
    one Jellyfin put there. Jellyfin ignores `AudioStreamIndex` unless
    `MediaSourceId` is sent too, so a choice asks `PlaybackInfo` twice: once to
    learn the source, once with both. Without the field the negotiation is byte-identical to
    before, including the direct-play decision;
  - **direct play first** (T9d): an MP4/M4V/MOV whose video (H.264 8-bit,
    or HEVC when the browser claims it) and audio (AAC/MP3, or AC3/E-AC3
    when claimed) the browser can decode is streamed as the **original
    file over HTTP Range** (`/api/playback/:id/file` → Jellyfin
    `Videos/{id}/stream?static=true`). No ffmpeg, instant seeks, and the
    player's clock is the file's own time, so subtitles line up by
    definition. Reason: with stream-copy HLS Jellyfin's playlist claims
    fixed 6 s segments that really cut on keyframes; after a seek hls.js
    re-bases its timeline by several seconds and subtitles drift (L32);
  - everything else (MKV, DTS/TrueHD, unsupported codecs) uses **HLS**;
    the backend **proxies** the playlist/segments, so the Jellyfin token
    never reaches the browser and there is no CORS issue. A chosen non-default
    audio track also uses HLS for the reason above (S2);
  - subtitles are **not** burned in and **not** served by Jellyfin: the
    backend converts the `.srt` to WebVTT, applies the user's stored offset
    and serves it as a side track. This avoids a forced full video
    transcode and makes offset correction possible.
- **Capability service** — reads (and on first run, configures) Jellyfin's
  hardware-acceleration settings through its API, and reads the subtitle
  worker's reported device (CUDA or CPU). Hardware detection lives where
  the work runs — not in the backend's own container. Exposed at
  `/api/capabilities`.
- **Storage service** — disk usage shown in the UI; configurable minimum
  free space (new downloads refused below it); manual removal either deletes
  everything (media, subtitles, torrent, row) or only what the user picked,
  in which case the item is archived and the kept files stay (S7). Optional
  auto-cleanup of watched items in a later phase.
- **Orphan torrent cleanup** (`torrent-cleanup.ts`) — Settings lists the
  top-level entries of `torrents/` that nothing needs and deletes the ones the
  user confirms; there is no periodic sweep. The one automatic use: once an
  import makes a movie `ready`, the torrents of its `previous_releases` are
  removed and the entries in its `kept_entries` (releases it was switched from
  or stalled on) that nothing needs are deleted, and both columns cleared; what
  cannot be deleted stays an ordinary leftover.
  `GET /api/storage/orphans` →
  `{ orphans: [{ name, bytes, active }], reclaimableBytes,
  unresolvedPartials }`; `POST /api/storage/orphans/clean` with `{ names }` →
  `{ deleted, failed, freedBytes }` (session required). An entry is kept when
  it holds a torrent that is needed (an item's selected or upgrade hash, the
  partial or previous-release hash of an unfinished item, a live download
  session, or a category
  other than `movies`), when it is an item's download path, or when it is the
  kept partial data of an unfinished item (`kept_entries`, one entry per
  release that left data; also matched by release title, and reported in
  `unresolvedPartials` when it cannot be located). Each entry is checked again
  after it is measured; unneeded torrents leave qBittorrent without their
  files, then the entry is renamed and deleted, so a download starting
  meanwhile creates a fresh one. Nothing outside `torrents/<entry>` is removed
  and symlinks are never listed or followed. If qBittorrent or the library
  cannot be read, nothing is deleted (`503
  unavailable`). Files with other hard links do not count as freed space.
- **Settings store** — the `settings` key/value table behind
  `GET/PUT /api/settings`: `quality_profile`, `subtitle_languages`,
  `capability_tier`, `min_free_gb` and `ui_theme` (S1). Every value is
  validated by the zod body schema and an invalid value is a `400
  invalid_request` that changes nothing; each reader also tolerates a
  malformed stored value (the theme falls back to `classic`). The theme has
  no env var and no per-device override: it is server-wide.
- **Watched store (S19)** — `watched(tmdb_id, watched_at)`, keyed by the
  TMDB movie rather than by the library item, so a movie can be marked from
  Browse before it is downloaded and the mark survives the item leaving the
  library. Marking is idempotent and keeps the first timestamp; there is no
  TMDB account/session call (auth is one admin password), which is the L4
  decision "Sólo en Cinema".

### 3. Subtitle worker (own code — Python)

Separate container; the tools it uses (alass, ffsubsync, faster-whisper,
translation models) are Python/Rust, not Node. Consumes jobs from the
backend's queue (SQLite-backed table polled by the worker, or Redis if
needed later) and reports stage progress back. See *Subtitle pipeline*.

### 4. Jellyfin (stock image)

- Library root: `/data/media/movies`. Realtime file monitoring is **not**
  relied on (it does not work across some Docker/WSL2 mounts); the import
  service always triggers an explicit scan.
- Does codec negotiation from the DeviceProfile the backend sends: remux to
  HLS when codecs are browser-compatible, transcode otherwise.
- Hardware transcode (NVENC / QSV / VAAPI) configured in Jellyfin itself.
- Not exposed to the LAN in the default compose file. A self-hoster may
  publish it to use Jellyfin's own UI as a fallback client.

### 5. qBittorrent (stock image) + gluetun

- qBittorrent uses gluetun's network namespace
  (`network_mode: service:gluetun`): if the VPN drops, torrent traffic
  stops (kill-switch). Running without a VPN is possible but must be an
  explicit opt-in in `.env`, with a warning in the docs (your IP is visible
  to every peer in the swarm).
- Saves to `/data/torrents`. Seeding is bounded by `TORRENT_AFTER_IMPORT`:
  `keep` seeds forever, `ratio` (the default) seeds until `TORRENT_SEED_RATIO`
  (1.0) **or** `TORRENT_SEED_MAX_HOURS` (48 h, `0` = no time cap) and then
  purges, `remove` purges as soon as the movie is ready. The backend sweeps
  every 60 s and purges with `delete(hash, deleteFiles=true)`, which removes
  only the torrent and its `torrents/` name — the hardlinked (or copied)
  `media/` file stays, so a purge frees no disk space, it only stops sharing.
  `TORRENT_RETENTION_DRY_RUN=true` logs what would be purged and deletes
  nothing. Before a purge the sweep verifies that the medium is imported, is
  a non-empty regular file outside the torrent's own directory, and that the
  torrent is 100 % finished; anything else is skipped, never deleted.

### 6. Prowlarr (stock image)

Aggregates public indexers and any private indexers the user adds behind
one Torznab API. No per-indexer code in Cinema.

## Quality profiles

The decision "which torrent to pick" is a profile, not a hardcoded rule.

**Always rejected:** cam / TS / telesync, H.264 **10-bit** (Hi10P — not
playable by browsers), releases failing the safety check.

- **Auto (default)** — prefer 1080p WEB-DL; size cap per resolution
  (e.g. 1080p ≤ ~8 GB);
  - **video:** prefer H.264 8-bit when no GPU transcoder is available
    (remux only, near-zero CPU); allow HEVC when hardware transcode exists;
  - **audio:** prefer AAC or AC3/E-AC3 ≤ 5.1; de-prioritize DTS / TrueHD /
    Atmos-only tracks (they always force an audio transcode — cheap, but not
    free, and pointless on TV speakers).
- **Max quality** — best release regardless of codec/size.
- **Minimal** — smallest healthy release.
- **Manual** — show the candidate list, user picks.

Profiles are user-editable; Auto's codec preference is derived from the
capability service.

### "A better version" (S8)

"Look for a better version" only downloads when the answer is unambiguous.
The comparison (`isBetterRelease`) is lexicographic over three ranks:

1. **resolution** — `480p < 720p < 1080p < 2160p`; a name that does not say
   (and an item whose current release is unknown) ranks below all of them. A
   1080p WEBRip therefore beats a 720p WEB-DL: more pixels are never a
   downgrade.
2. **source** — the profile's own order: Auto puts a clean WEB-DL above
   BluRay, Max the other way round, and **Minimal has no source order** (it is
   a size policy, so it can only ever upgrade the resolution).
3. **codec** — Auto/Manual only: H.264 first; HEVC/AV1 next when a hardware
   transcoder exists, and any of them above HEVC without one.

Size, seeders and the swarm decide *which* of the better candidates is taken
(`pickAutoRelease`), never *whether* an upgrade happens — and the torrent the
item already plays is never a candidate, however its name parses. That pick
has the same preference as a first download (L6): an eligible release the id
terms found wins over a text-only hit, and the text hits are taken only when
none exists.

**Choosing the release instead (S1, T2).** The comparison above answers "is
there something better?". The other question — "I want *that* release" — is
answered by the same run with a `releaseId` in the body: the release is
resolved from the picker's own search (rejected releases included), the
strictly-better filter is skipped and the chosen torrent starts the upgrade
run. A lower resolution is therefore allowed; what the user gains is whatever
the name says (the original-language audio the sharper file lacks). The file
on disk stays playable, the swap and its guards are exactly the ones
(`importUpgrade`) — the swap never looks at the resolution — the subtitle
tracks are kept and re-validated, and the old torrent is removed after the
swap. Two answers change nothing: `404 release_not_found` for an id the
indexers no longer return, `409 already_current` when the chosen id is the
torrent the item plays today (`sameInfoHash`, case-insensitive).

A run left in `searching` by a restart is recovered by the upgrade poller:
outside a live start in this process the state can never advance (and the
route could only answer `upgrade_in_progress`), so the half-added upgrade
torrent is dropped together with its files and the run is cleared. The
playable file, its torrent and the item are untouched, and the button works
again. The swap accepts the movie folder in both its lexical and its real
form (the same guard removal uses), so `LIBRARY_DIR` may be a mount or a
symlink; the item payload carries neither the stored magnets nor the
upgrade's download path.

**Clarification — "MKV" vs "direct play":** files stay on disk as
downloaded (usually MKV). Browsers cannot play the MKV container, so even a
fully compatible release is **remuxed** into HLS (stream copy, no quality
loss, negligible CPU). "Transcode" means re-encoding and only happens when a
codec is not supported by the client.

## Subtitle pipeline (the differentiator)

Runs in the subtitle worker per imported item. **The target language is
configurable** (`SUBTITLE_LANGUAGES`, e.g. `es`; default from `.env`). It
never blocks playback: the movie is watchable as soon as media is `ready`,
and subtitles appear when their job completes.

1. **Exact match** — OpenSubtitles by **file hash** (moviehash). A hash
   match was made for this exact release: use it directly, no sync needed.
2. **Search** — by IMDb/TMDB id and release name across OpenSubtitles and
   other sources (e.g. subdl), target language first, then English.
   **Quota-aware:** OpenSubtitles' API has a low daily download quota on
   free accounts (verify current limits), so candidates are downloaded
   **one at a time**, stopping at the first one that passes validation;
   every downloaded file is cached.
3. **Sync & validate**
   - **alass** first: segment-based alignment, handles different cuts
     (extra/removed scenes, ads) as well as constant offsets;
   - **ffsubsync** as fallback for offset + framerate drift;
   - **validation score (own metric):** overlap ratio between subtitle cues
     and speech segments detected by VAD on the same audio. Tools' internal
     scores are not comparable across candidates; this metric is. Below a
     threshold → reject, try the next candidate.
4. **Translate** — when only English (or another language) subtitles
   exist: context-aware translation in batches of cues (not line by line),
   preserving timings. Pluggable engine:
   - default, free and local: an open model (e.g. NLLB, or an LLM through
     Ollama) — required for an open-source project with no paid keys;
   - optional: an external LLM API configured by the user.
5. **Generate (last resort)** — nothing usable found:
   - **faster-whisper** with **VAD filter enabled** (without it Whisper
     hallucinates text over silence and music);
   - model chosen by capability: `large-v3` int8 on GPUs with ≥ 6 GB VRAM
     (best for Korean), `medium`/`small` on weaker GPUs or CPU;
   - transcribe in the source language, then translate (step 4). Whisper's
     built-in translation only targets English, so it is used as an
     intermediate only when it helps;
   - output marked as "auto-generated" in the UI.
6. **Persist** — `<Title> (<Year>).<lang>.srt` next to the video (Jellyfin
   can also use it as a fallback client). User offset corrections are stored
   in the DB and applied when the backend serves WebVTT; files are never
   mutated.

**GPU sharing:** Whisper and Jellyfin's transcoder share one GPU. The worker
pauses (or falls back to CPU) while a playback session that requires a
transcode is active, and resumes afterwards. Playback always wins.

Step 5 is the answer to "Korean movies never have subtitles": when the
ecosystem has nothing, the system transcribes and translates.

## Hardware capability tiers (why this works on a weak laptop)

The repo is open source and self-hostable on very different machines. The
design rule: **real-time work must be optional; slow hardware degrades, never
breaks.**

| Capability | GPU (NVENC/QSV + CUDA) | CPU-only laptop |
|---|---|---|
| Catalog / TMDB | instant | instant |
| Download | network-bound | network-bound |
| Playback, compatible codecs (H.264 8-bit + AAC/AC3) | remux to HLS, negligible | remux to HLS, negligible |
| Playback, incompatible audio only (DTS/TrueHD) | audio transcode, cheap | audio transcode, cheap |
| Playback, HEVC | hardware transcode, real-time | software transcode — may not be real-time; **avoided by Auto preferring H.264** |
| Subtitle sync (alass/ffsubsync) | seconds | ~1 min |
| Whisper generate | minutes (`large-v3` int8) | hours with a smaller model — queued, optional, can be disabled |

The capability service picks the tier automatically; users can override it
in settings.

## Security model (phase 1)

- Single published port (Cinema Backend); everything else is internal.
- App-level authentication on every route, including streams and subtitles.
- Secrets (TMDB key, OpenSubtitles credentials, VPN credentials, Jellyfin
  API key, qBittorrent password) only in `.env`, never committed
  (`env.example` documents them). The Jellyfin token never reaches the
  browser.
- Torrent traffic only through the VPN by default (kill-switch via
  gluetun).
- Pre-download file-list inspection rejects executable/archived fakes.
- Not designed for internet exposure. Remote access, if wanted, should go
  through a VPN such as Tailscale/WireGuard, not port-forwarding.

## Deployment / distribution

- **`docker compose up`** — backend (+ SPA), subtitle worker, Jellyfin,
  qBittorrent, gluetun, Prowlarr; one `/data` volume; `.env` for keys and
  paths.
- GPU is optional (NVIDIA Container Toolkit for NVENC/CUDA, `/dev/dri` for
  QSV/VAAPI); without it the stack runs in the CPU-only tier.
- **Reference host: Linux.** Windows is supported through Docker Desktop
  with WSL2, with caveats documented:
  - keep `/data` **inside the WSL2 filesystem**, not on a bind-mounted
    `C:\` path (slow I/O for large files, no file-change events, and
    hardlinks fail across mounts);
  - NVENC/CUDA inside WSL2 containers depends on the NVIDIA driver version;
    if hardware transcode is unavailable, running Jellyfin natively on
    Windows is a supported alternative.
- macOS: CPU-only tier (no GPU passthrough to Docker).

## Phase roadmap

- **Phase 1 (this document)** — web client; movies only; configurable
  subtitle language; Auto quality profile; VPN by default; docker compose.
  TV remote input validated (pointer, no key events) — see Frontend.
- **Phase 1.5** — series (season/episode model, season packs,
  per-episode search and subtitles).
- **Phase 2** — TV-native clients (Tizen `.wgt`, Android TV APK) reusing the
  same frontend; DLNA fallback; multiple user profiles; automatic cleanup
  of watched items.

## Explicit non-goals (phase 1)

- TV app installation / home-screen icons.
- Series.
- Public internet hosting or multi-tenant use — this is a home-server app.
- Replacing Jellyfin's transcode engine with custom ffmpeg orchestration.
- Checking torrent availability for whole catalog lists.
