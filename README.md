# Cinema

Self-hosted, **web-only** Netflix-style app for browsing, downloading and
watching movies via torrents — with automatic subtitle synchronization,
translation and generation. Built to run on a home PC and be opened from a
Smart TV's browser (no TV app installation).

> **Status:** early development. Phase 1 (movies, web client) is in progress.
> See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and
> [`odd/tasks/cinema-phase1.md`](odd/tasks/cinema-phase1.md).

## ⚠️ Legal notice

This project is a tool. **You** are responsible for complying with the
copyright law of your jurisdiction and for only downloading content you have
the right to obtain. The authors provide no content and do not condone
copyright infringement. Some jurisdictions restrict the use of torrent
networks entirely — use at your own risk.

## What it does

- **Catalog** from TMDB: new digital releases, genres, origin country (e.g.
  Korean thriller), search — a "what exists" browse experience.
- **On-demand download** through qBittorrent, with a VPN kill-switch by
  default. Torrent availability is checked per item, never for whole lists
  (indexers rate-limit).
- **Quality profiles** (Auto / Max / Minimal / Manual) that pick the right
  release for your hardware: codec, resolution, audio, size and seeders.
- **Playback** through Jellyfin, which remuxes or transcodes to HLS based on
  what the requesting browser actually supports. The MKV stays on disk; the
  server decides at play time.
- **Subtitle pipeline** — the differentiator. For every item it: matches by
  file hash → searches (OpenSubtitles/subdl, quota-aware) → auto-syncs and
  scores candidates (alass + ffsubsync) → translates when only other-language
  subs exist → and as a last resort **generates** subtitles with
  faster-whisper and translates them. "No subtitles exist" is no longer a
  dead end (e.g. Korean cinema).

## How it works

```
TV browser ──HTTP──▶ Cinema Backend ──▶ Jellyfin (playback)
                     (catalog, download        qBittorrent (torrents)
                      orchestration, subs)     Prowlarr (indexers)
                                               Subtitle worker (Python)
```

Only the backend port is published to the LAN. Torrent traffic leaves only
through the VPN tunnel (gluetun kill-switch).

## Tech stack

| Part | Stack |
| --- | --- |
| Backend | Node ≥ 22, TypeScript, Fastify, better-sqlite3, vitest |
| Web | React, Vite, TypeScript, hls.js |
| Subtitle worker | Python 3.12 (alass, ffsubsync, faster-whisper) |
| Engines | Jellyfin, qBittorrent, Prowlarr, gluetun |

## Repository layout

```
backend/   Node orchestrator (catalog, download, import, playback proxy, subs)
web/       React SPA (pointer-first UI for TV remotes)
worker/    Python subtitle pipeline
shared/    API types shared between backend and web
docs/      ARCHITECTURE.md (source of truth for the design)
odd/       task plan and log
tools/     dev tools (tv-probe: Smart TV browser capability probe)
```

## Getting started

> Full install guide lands with `T16`. Until then, this is the short path.

1. `cp env.example .env` and fill in the values (TMDB key, VPN credentials,
   etc.). See `env.example` for every variable and where to get it.
2. `docker compose up` — brings up gluetun, qBittorrent, Prowlarr, Jellyfin,
   the subtitle worker and the Cinema backend.
3. Open `http://<your-server-ip>:8082` in the TV's browser (the port is
   `APP_PORT` in your env file; 8080 is already used by other services).

Requirements: Docker with Docker Compose, a free TMDB API key, and a VPN
subscription (recommended). A GPU is optional — the stack degrades to
CPU-only automatically (see the hardware capability tiers in
`docs/ARCHITECTURE.md`).

> **Windows/WSL2 note:** keep `DATA_DIR` inside the WSL2 filesystem, not on a
> bind-mounted `C:\` path — large-file I/O is slow there, file-change events
> do not propagate, and hardlinks fail across mounts.

## Attribution

This product uses the [TMDB](https://www.themoviedb.org/) API but is not
endorsed or certified by TMDB.

## License

[GNU AGPL-3.0](LICENSE) — see the license file for terms.
