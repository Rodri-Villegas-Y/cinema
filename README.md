# Cinema

Self-hosted, **web-only** Netflix-style app: browse the catalog, request a
movie, and the system finds a torrent, downloads it, imports it, gets
subtitles that actually fit the film, and plays it in a Smart TV's browser.
No TV app to install — the TV just opens a URL on your home network.

> **Status:** Phase 1 (movies, web client) is complete. Series are planned for
> Phase 1.5. Design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) ·
> Install: [`docs/INSTALL.md`](docs/INSTALL.md) · Task log:
> [`odd/tasks/cinema-phase1.md`](odd/tasks/cinema-phase1.md).

## Screenshots

Shown with the **Videoclub** theme (see [Themes](#themes)). Posters and cast
photos come from TMDB.

| Browse | Library |
| --- | --- |
| ![Browse with genre, country, year, cast and director filters](docs/screenshots/browse.png) | ![Library with posters, separate state badges and a download bar](docs/screenshots/library.png) |
| **Movie detail** | **Player** |
| ![Movie detail with original title, quality, cast and actions](docs/screenshots/movie-detail.png) | ![Player with subtitle picker and sync offset](docs/screenshots/player.png) |

## ⚠️ Legal notice

This project is a tool. **You** are responsible for complying with the
copyright law of your jurisdiction and for only downloading content you have
the right to obtain. The authors provide no content and do not condone
copyright infringement. Some jurisdictions restrict the use of torrent
networks entirely — use at your own risk.

## Features

**Browse**
- Catalog from TMDB: new digital releases, trending, and a filter panel with
  genre, origin country, year range, one actor/actress and one director, plus
  a title search.
- Filters **and the page** travel in the URL (`/browse?…`), so opening a movie
  and pressing the browser's Back returns to exactly the same filtered page.
  Active filters show as removable chips with a *Clear all* action.
- Every card has a **+ / ✓ library toggle** (`Add <title> to library` /
  `Remove <title> from library`) that only touches library membership — no
  download — and an **In library** pill on the movies that are in it. Movies
  already in the library open the remove dialog instead of adding.
- Movies you have already seen carry an **eye pill (`Watched`)** on the
  poster. The mark is stored by Cinema itself (there is no TMDB account), so
  it also works for a movie that was never downloaded. See *Watched* below.
- Pointer-first UI built for TV remotes that move a cursor (no key events
  needed): large hit targets, edge-scrolling rows, on-screen keyboard.

**Detail** (`/movie/{id}`)
- Title with the original title underneath when TMDB has a different one,
  runtime (`2 h 12 min`), year, release date, rating and genres.
- Collapsed synopsis: three lines with a *Show more* / *Show less* toggle, and
  no toggle at all when the text already fits.
- **Main cast** — the top billed people, each one opening Browse filtered by
  that actor/actress; the director(s) link to Browse filtered by director.
- The same **+ / ✓ library toggle** as the Browse cards, so a movie can join
  the library without being downloaded.
- **Mark as watched / Watched** toggles the local watched mark (also shown as
  an eye pill over the poster).
- **Add to list** (once you have created lists in Settings) opens a dropdown
  with a checkbox per list: a movie can be in several lists at once, and
  removing it from all of them is what puts it back with the ungrouped
  movies.
- For a movie you can already play, **Look for a better version** replaces the
  old "Download again" (which did nothing on a playable movie): it searches
  the indexers for a release that is strictly better than the file you have —
  higher resolution first, then the quality profile's own source/codec order —
  and downloads it **while the current file keeps playing**. The new file
  replaces the old one only once it is fully imported, the subtitle tracks are
  kept (the subtitle job re-validates them against the new timing) and the old
  torrent is removed after the swap. "No better release" changes nothing.
- Next to it, **Choose another version** opens the same release picker to
  replace the file with the release *you* pick — a lower resolution included.
  The row marked *Current* is the release on disk (it cannot be chosen), the
  copy says the current file stays playable until the new one is downloaded
  and that subtitles are kept and re-synced, and a lower resolution is allowed
  and flagged — that is how you take the 720p that carries the original audio
  instead of the 1080p you have. The swap is the same safe one, so a failed or
  stalled replacement leaves the old file playable.

**Download**
- **Advanced download** — pick the release yourself when the automatic choice
  is wrong, for example the 720p that carries the original audio instead of
  the default 1080p. The picker lists every release the indexers found with
  its quality, size, seeders, the indexer it came from and the language tags
  read from its name, marks the one the normal Download would take, and starts
  the one you choose. The same picker replaces the file of a movie you already
  play (see Detail).
- Availability is checked **per movie, on demand** through Prowlarr (never for
  whole lists — indexers rate-limit).
- **Every indexer you add in Prowlarr is used.** A search sends the IMDb/TMDB
  id (which only YTS and RuTor understand) *and* the movie's titles — the
  localized one, TMDB's original title and the English one — so the 80+ public
  text-only indexers (The Pirate Bay, 1337x, LimeTorrents…) contribute too.
  The same torrent on two indexers is one choice, and a release found by title
  only has to prove itself with its name: it must carry the movie's year (±1)
  **and** be one of its known titles (case, accents, punctuation and a leading
  "The" do not matter), so sequels that share a year are dropped. A release
  found by id keeps today's rules. **Adding a source** is adding the
  indexer in Prowlarr (*Indexers → Add*): no Cinema setting, no restart, and
  the search cache expires after 2 minutes.
- **The automatic pick stays with the id indexers.** When the movie's id
  search returns something eligible, a normal Download takes the best of those
  releases; text-only hits are the fallback for movies the id indexers do not
  know. Adding The Pirate Bay therefore cannot silently change the release a
  plain Download fetches, and the picker's *Recommended* row follows the same
  rule.
- **Quality profiles** — Auto (1080p, size-capped, H.264 preferred on CPU-only
  hosts), Max, Minimal, Manual. CAM/TS releases and H.264 10-bit are always
  rejected.
- qBittorrent download with a **safety check of the file list** before any
  data arrives (no executables, no password archives, a real video file),
  automatic fallback to the next release on dead swarms or stalls. A release
  you pick yourself is never swapped: it waits for its peers.
- Optional **VPN kill-switch** (gluetun) and configurable **torrent
  retention** (`keep` / seed to a `ratio` / `remove` once imported).
- **Minimum free space guard**: new downloads are refused when the disk is
  nearly full.

**Library** (`/library`)
- A movie can be **in the library without being downloaded**: adding it from
  Browse or Detail creates the item, the card shows a `Not downloaded` pill
  and a **Download** action that starts the normal request/download flow.
- **Your lists** — created, renamed and deleted in Settings. With at least
  one list, the library opens with one square card per list (its name,
  styled by the theme); a card shows exactly this grid filtered to that
  list's movies, with *‹ All lists* to go back. Movies in no list follow
  under *Movies without a list*, hidden when every movie is grouped. With no
  lists the screen is exactly the plain grid.
- Each card shows the movie's **poster** (stored from TMDB when the movie is
  requested) with a placeholder when there is none.
- The media and subtitle states are **separate pills** (`Ready` +
  `Subtitles ready`, `Download stalled` + `Subtitles queued`…), each one with
  an icon and a label, never colour alone.
- A downloading movie shows a **progress bar** with percent, downloaded/total
  size and the estimated time left; the data is readable over REST
  (`GET /api/library/items`), so it works without the WebSocket channel.
- A better version on its way shows the same bar with **Upgrading to 1080p…**
  while the current file stays playable, and the poster keeps its eye pill when
  the movie is marked watched.
- Library cards are **compact** (poster, title, year, the two pills and
  Play/Download); the release quality and removal live on the movie's detail
  screen, where the `In library` toggle opens the remove dialog.
- **Remove asks what to delete**: the video file (with its size), the
  downloaded subtitles and the AI/transcribed subtitles — the last group is
  **kept by default** because it cost GPU time. The dialog shows a live
  summary of what goes and what stays. Selecting everything is a full delete;
  otherwise the movie leaves the library and the files you kept stay on disk,
  ready to be reused when you add the movie again.

**Watch**
- Browser-compatible files (MP4 H.264/AAC…) are **played directly** with HTTP
  Range — instant seeking, no transcoding. Anything else goes through
  Jellyfin as HLS (remux, or transcode only when the codec is unsupported).
- Player with auto-hiding controls, seek bar, ±10/30 s, volume, fullscreen.
  *Back* returns to the movie's detail page.
- **Audio tracks.** A multi-language file lists its audio tracks (language,
  codec, channels) behind the *Audio* button; picking one switches the sound
  mid-film and keeps the position, the play/pause state and the volume. The
  original-language track is often the second one, so this is how it gets
  heard. The choice is remembered per movie.

**Subtitles** — the differentiator. For every movie, in order, stopping as
soon as the wanted language is covered:
1. **Sidecar** — a `.srt` already next to the video.
2. **OpenSubtitles** — hash match first, then IMDb id; quota-aware (one
   download at a time, cached).
3. **Sync & validate** — every candidate is scored against the film's own
   speech (voice activity detection) and repaired with `alass` /
   `ffsubsync` when it is off; bad candidates are rejected.
4. **Translate** — from another language (usually English) with a free local
   model (OPUS-MT on CTranslate2), or Ollama / any OpenAI-compatible API.
5. **Generate** — last resort: transcribe the audio with **faster-whisper**
   in the film's original language (from TMDB), then translate. This is what
   makes Korean cinema with no subtitles watchable.

Subtitles are drawn **over the picture**, can be shifted ±0.5 s per track
(with Reset), and never block playback: a movie is watchable as soon as the
file is ready.

**Watched** (`/watched`)
- Mark a movie as watched from its Detail page (**Mark as watched** /
  **Watched**, `aria-pressed`); its poster then shows an **eye pill** on
  Browse, Library and Detail.
- Stored **locally**, keyed by the TMDB movie: no TMDB account or session is
  involved, and the mark survives the movie leaving the library.
- The **Watched** view shows those movies, posters only, on one horizontal
  shelf per release year: newest year first and latest release first inside it.
  A year that does not fit on screen is a carousel with left/right arrows, and
  older years are drawn as you scroll down. Above it, four KPIs: total films and hours, top
  genre, top director and top actor (counted once per movie, not per rewatch;
  ties are announced).
- One screen follows the active theme: **Videoclub** draws the pieces as
  cassettes and **Classic** draws them as film frames, with the KPI tiles,
  shelf headings and controls matching each theme. Clicking a piece opens a
  native dialog with the large poster (placeholder when TMDB has none),
  title, year, runtime, country, TMDB rating, genre chips, director,
  the same cast photo row as Detail, **Go to movie** and **Remove from watched**. Escape, the
  backdrop and the close button dismiss it and return focus to the piece.
- The day a movie was marked is not shown or used: it is not the day it was
  actually seen.
- `GET /api/library/watched/overview` serves the aggregates and film
  metadata; the backend caches each movie's metadata for 30 days.

**Operate**
- **Activity log** per movie (collapsed by default): requested, release
  picked, metadata, download progress, import, every subtitle step — so you
  can tell "stuck" from "working".
- **Settings**: disk usage, minimum free space, default quality profile,
  subtitle languages, hardware tier (GPU/CPU) display and override, the
  **Appearance** theme picker, and **Lists** — the named groups that segment
  your library (created, renamed and deleted here; movies join from their
  detail screen).
- **Delete** a movie (media + subtitles + torrent) from the library.
- Pages refresh by themselves while things change (no F5).

### Themes

Two looks ship today — **Classic** (the default, blue/cyan/violet) and
**Videoclub** — chosen in *Settings → Appearance*; the choice is server-wide,
so the TV picks it up on its next refresh.

- Each card previews its theme's artwork and description; picking one applies
  it immediately and saves it (`PUT /api/settings { uiTheme }`).
- The choice is mirrored in the browser's `localStorage` and applied before
  the app renders, so a reload (or the login screen) shows the last theme
  instead of flashing the default — TV browsers cache aggressively.
- Backgrounds are the real artwork, fixed behind the UI with a dark scrim, so
  panels, badges and buttons stay readable over them.
- **Adding a theme** is two edits and one image: an entry in
  `THEMES` (`web/src/lib/themes.ts`), a `[data-theme='<id>']` block in
  `web/src/themes.css` (tokens + component rules), and optionally
  `web/src/assets/themes/<id>.jpg` imported from that block. The Settings
  cards, the startup apply and the theme ids in the backend
  (`UI_THEMES` in `backend/src/settings.ts`) are the only places to touch; see
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#themes-s1-t10).

### Phone mode

Under 600 px wide (or a touch phone on its side) every screen switches to a
phone layout; the TV and PC layouts are untouched. Handy when the phone is
mirrored to a TV whose own browser cannot play the video.

- Compact top bar with a scrolling nav, 2-column poster grids, dialogs as
  bottom sheets, no sideways page drift, no on-screen keypad on touch devices.
- The player fills the width (landscape: the whole screen) with one row of
  icon controls; the CC and audio menus open as bottom sheets. A tap on the
  hidden controls only brings them back; fullscreen tries to lock landscape.
- Subtitles drop the TV's 1.2rem floor (a 12 px floor instead), so they are
  about half their old size on a phone, close to the TV proportion
  (`web/src/lib/subtitle-size.ts`).
- The phone conditions live in `web/src/lib/use-phone.ts` and the phone
  blocks at the end of `web/src/styles.css`; keep them in step.

## How it works

```
 TV / PC browser
       │  HTTP (one port on the LAN)
       ▼
┌────────────────────── Cinema backend (Node) ───────────────────────┐
│ auth · TMDB catalog · availability · download orchestration ·      │
│ import · playback proxy (direct file / HLS) · WebVTT subtitles ·   │
│ settings · storage · activity log · SQLite                          │
└──┬───────────────┬───────────────┬────────────────┬────────────────┘
   │               │               │                │ internal HTTP API
   ▼               ▼               ▼                ▼ (bearer token)
 Prowlarr      qBittorrent      Jellyfin      Subtitle worker (Python)
 (indexers)    (+ gluetun VPN)  (playback)    sidecar · OpenSubtitles ·
                                              sync · translate · Whisper
```

Only the backend is reachable from the LAN; Jellyfin, qBittorrent and Prowlarr
listen on `localhost` for one-time setup. The worker never opens the database:
it claims jobs and reports progress over the backend's internal API.

**Life of a movie** — two independent state machines, so subtitles never
gate playback:

```
media:      requested → searching → downloading → importing → ready
                                  ↘ stalled / no-torrent-found / rejected / failed
subtitles:  pending → searching → syncing → translating → generating → ready | none
```

1. You press **Download**: the backend asks Prowlarr for releases — by IMDb/
   TMDB id and by the movie's titles, so text-only indexers answer too — picks
   one by quality profile (preferring what the id indexers found), and adds it
   to qBittorrent.
2. When the file list arrives it is safety-checked, then the download runs
   (dead swarm or stall → next release, unless you picked the release
   yourself: then it keeps waiting).
3. The finished video is **hardlinked** into
   `media/movies/<Title> (<Year>) [tmdbid-<id>]/` (no copy, no extra space) and
   Jellyfin is asked to scan it → `ready`.
4. The subtitle worker claims the movie and runs the pipeline above, writing
   `<Title> (<Year>).<lang>.srt` next to the video.
5. Play: the backend serves the file directly (or Jellyfin's HLS) and the
   subtitles as WebVTT with your stored offset applied.

## Hardware tiers

Real-time work is optional; slow hardware degrades, never breaks.

| | GPU (NVIDIA) | CPU-only (laptop) |
|---|---|---|
| Playback of compatible files | direct / remux | direct / remux |
| HEVC playback | hardware transcode | avoided: Auto prefers H.264 |
| Subtitle sync | seconds | ~1 min |
| Whisper generation | minutes (`large-v3`) | ~30 min per film (`small`), optional |

## Getting started

Full guide (Linux, Windows + Docker Desktop, VPN, GPU, opening it on the TV,
acceptance checklist, troubleshooting): **[`docs/INSTALL.md`](docs/INSTALL.md)**.

```bash
cp env.example .env           # set ADMIN_PASSWORD, TMDB_API_KEY, MEDIA_ROOT…
docker compose up -d --build
# one-time: Jellyfin library + API key, Prowlarr indexers, qBittorrent password
# optional VPN kill-switch:
docker compose -f docker-compose.yml -f docker-compose.vpn.yml up -d
```

Open `http://<server-ip>:8082` on the TV (`APP_PORT`). On Windows + Docker
Desktop the port may only answer on `localhost`; the guide explains
`tools/lan-proxy.mjs` and how to install it as an automatic service.

Requirements: Docker Compose v2.24+, a free TMDB API key, Prowlarr indexers of
your choice, and optionally a VPN subscription and an OpenSubtitles account.
Every setting is documented in [`env.example`](env.example).

## Project structure

```
backend/        Node 22 + TypeScript + Fastify + better-sqlite3
  src/            app.ts (routes wiring) · index.ts (process wiring)
                  tmdb · indexer · quality · release (catalog & release picking)
                  torrent · downloads · safety · retention (qBittorrent)
                  imports · jellyfin · playback (library & streaming)
                  subtitles · subtitle-jobs (WebVTT + worker job queue)
                  watched (local S19 marks)
                  settings · storage · capabilities · removal · events · upgrade
                  routes/ (HTTP API) · db.ts (migrations)
  test/           vitest
web/            React + Vite + TypeScript SPA, served by the backend
  src/screens/    Dashboard · Browse · Detail · Library · Watched · Player · Settings · Login
  src/lib/        API client, routing, player/subtitle helpers, live refresh
                  watched/upgrade presentation rules
  test/           vitest (pure helpers)
worker/         Python 3.12 subtitle pipeline (own Docker image)
  cinema_worker/  pipeline · sidecar · opensubtitles · sync · translation/ ·
                  transcribe · generate_stage · client (internal API)
  tests/          unittest (also run during the image build)
shared/         placeholder workspace (no shared code yet)
docs/           ARCHITECTURE.md (design) · INSTALL.md (install & operations)
tools/          lan-proxy.mjs + windows/ installer · tv-probe (TV capability probe)
odd/tasks/      the implementation plan and decision log (specs, tasks, log)
docker-compose*.yml   base stack · VPN override · GPU override
```

## Development

```bash
npm ci                                   # backend + web workspaces
npm test --workspace backend             # vitest
npm test --workspace web
npm run typecheck --workspace backend    # same for web
npm run build --workspace web            # SPA → web/dist (served by the backend)

cd worker && PYTHONPATH=. python -m unittest discover -s tests
# or inside the image: docker compose run --rm worker python -m unittest discover -s tests
```

Contributor and AI-agent conventions: [`AGENTS.md`](AGENTS.md).

## Tech stack

| Part | Stack |
| --- | --- |
| Backend | Node ≥ 22, TypeScript, Fastify, better-sqlite3, zod, vitest |
| Web | React, Vite, TypeScript, hls.js |
| Subtitle worker | Python 3.12, ffmpeg, webrtcvad, alass, ffsubsync, CTranslate2 + OPUS-MT, faster-whisper |
| Engines | Jellyfin, qBittorrent, Prowlarr, gluetun (optional) |

## Attribution

- This product uses the [TMDB](https://www.themoviedb.org/) API but is not
  endorsed or certified by TMDB.
- Subtitles from [OpenSubtitles.com](https://www.opensubtitles.com/) (your own
  account).
- Translation models: [Helsinki-NLP OPUS-MT](https://github.com/Helsinki-NLP/Opus-MT)
  (Apache-2.0), run with [CTranslate2](https://github.com/OpenNMT/CTranslate2).
- Speech recognition: [faster-whisper](https://github.com/SYSTRAN/faster-whisper)
  (MIT) with OpenAI Whisper models (MIT).

## License

[GNU AGPL-3.0](LICENSE) — see the license file for terms.
