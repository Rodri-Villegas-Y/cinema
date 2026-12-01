# Cinema

Self-hosted, **web-only** Netflix-style app for browsing, downloading and
watching movies via torrents — with automatic subtitle synchronization,
translation and generation. Built to run on a home PC and be opened from a
Smart TV's browser (no TV app installation).

> **Status:** Phase 1 (movies, web client) is feature-complete; the final
> on-TV acceptance run is in `docs/INSTALL.md` §10.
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
- **On-demand download** through qBittorrent, with an optional VPN
  kill-switch (gluetun override). Torrent availability is checked per item,
  never for whole lists (indexers rate-limit).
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
through the VPN tunnel when you run the VPN override.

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
docs/      ARCHITECTURE.md (design), INSTALL.md (install + operations guide)
odd/       task plan and log
tools/     lan-proxy (Windows LAN access), windows/ service installer, tv-probe
```

## Getting started

Full guide: **[`docs/INSTALL.md`](docs/INSTALL.md)** (Linux, Windows + Docker
Desktop, VPN, GPU/CPU tiers, opening it on the TV, acceptance checklist).

```bash
cp env.example .env          # set ADMIN_PASSWORD, TMDB_API_KEY, MEDIA_ROOT
docker compose up -d --build
# one-time: Jellyfin library + API key, Prowlarr indexers, qBittorrent password
# with the VPN kill-switch:
docker compose -f docker-compose.yml -f docker-compose.vpn.yml up -d
```

Open `http://<your-server-ip>:8082` in the TV's browser (`APP_PORT`). On
Windows + Docker Desktop the port may answer only on localhost — the guide
explains `tools/lan-proxy.mjs` and how to run it automatically.

Requirements: Docker Compose v2.24+, a free TMDB API key, and a VPN
subscription (recommended). A GPU is optional — the stack runs CPU-only (see
the hardware capability tiers in `docs/ARCHITECTURE.md`).

## Attribution

This product uses the [TMDB](https://www.themoviedb.org/) API but is not
endorsed or certified by TMDB.

## License

[GNU AGPL-3.0](LICENSE) — see the license file for terms.
