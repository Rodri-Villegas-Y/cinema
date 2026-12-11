# Install guide

Cinema runs as a Docker Compose stack on a home PC and is opened from a Smart
TV's browser. This guide covers Linux (the reference host), Windows with
Docker Desktop (the setup it was developed and tested on), the CPU-only and
GPU tiers, LAN access for the TV, and an acceptance checklist.

> **Legal:** you are responsible for what you download. See the notice in the
> [README](../README.md#️-legal-notice).

## 1. Requirements

| Need | Notes |
| --- | --- |
| Docker + Compose **v2.24+** | The VPN override uses `!reset`, which older Compose versions reject. Check with `docker compose version`. |
| TMDB API key | Free: <https://www.themoviedb.org/settings/api>. |
| Prowlarr indexers | You add them yourself (step 4); Cinema ships none. |
| VPN subscription | Strongly recommended (step 6). Without it your IP is visible to every peer in the swarm. |
| OpenSubtitles account | Optional: API key + login. Free accounts get ~20 subtitle downloads/day. |
| Disk | Movies are 2–8 GB each. Put `MEDIA_ROOT` on a big disk. |
| GPU | **Optional.** The stack runs CPU-only (section 7). |

Hardware reference used during development: Ryzen 7 5800X, 32 GB RAM,
GTX 1660 Ti, Windows 10 + Docker Desktop. A laptop works; slow steps (sync,
Whisper) just take longer and never block playback.

## 2. Configure

```bash
cp env.example .env     # Windows: copy env.example .env
```

Edit `.env`. The values you must set:

| Variable | What |
| --- | --- |
| `ADMIN_PASSWORD` | The single login of the web app. |
| `TMDB_API_KEY` | Catalog data. |
| `MEDIA_ROOT` | Where `torrents/` and `media/` live (one disk — see below). |
| `DATA_ROOT` | Config + database (small; back it up). |
| `JELLYFIN_API_KEY`, `PROWLARR_API_KEY`, `QBITTORRENT_PASSWORD` | Filled in during step 4. |

Optional but useful: `SUBTITLE_LANGUAGES` (default `es`), `OPENSUBTITLES_*`,
`MIN_FREE_GB` (new downloads are refused below this free space, default 20),
`TORRENT_AFTER_IMPORT` (`keep` | `ratio` | `remove`, see `env.example`),
`STALLED_RETRY_INTERVAL_MINUTES` / `STALLED_RETRY_MAX_DAYS` (stalled, not-found
and failed downloads are retried automatically every hour for 7 days by
default; `0` turns the retry off / removes the cap).
Every variable is documented in `env.example`.

**One disk for `torrents/` and `media/`.** Both folders live under
`MEDIA_ROOT` so the import step can *hardlink* a finished download into the
library (no copy, no extra disk space). If they sit on different filesystems
the import falls back to copying and you pay double disk space.

## 3. Start the stack

```bash
docker compose up -d --build
```

The first build downloads the subtitle worker's toolchain (ffmpeg, alass,
ffsubsync, CTranslate2, faster-whisper, the en→es translation model) and takes
several minutes. Add more translation pairs at build time, e.g. for Korean
films:

```bash
docker compose build --build-arg TRANSLATION_PAIRS="en-es ko-en" worker
```

Setup UIs are bound to **localhost only**; only the Cinema port is for the LAN:

| Service | URL | Purpose |
| --- | --- | --- |
| Cinema | `http://localhost:8082` (`APP_PORT`) | the app |
| Jellyfin | `http://localhost:8096` | one-time setup |
| Prowlarr | `http://localhost:9696` | indexers |
| qBittorrent | `http://localhost:8081` | one-time password |

## 4. One-time service setup

1. **Jellyfin** — finish the setup wizard. Add a *Movies* library pointing at
   `/media/movies`. Disable "real-time monitoring" (it does not work across
   Docker mounts; Cinema triggers explicit scans). Create an API key under
   *Dashboard → API Keys* and put it in `JELLYFIN_API_KEY`.
2. **Prowlarr** — add one or more indexers (*Indexers → Add*). Copy the API key
   from *Settings → General* into `PROWLARR_API_KEY`.
3. **qBittorrent** — the first start prints a temporary password
   (`docker compose logs qbittorrent`). Log in at `localhost:8081`, set your own
   password (*Tools → Options → Web UI*) and put it in `QBITTORRENT_PASSWORD`.
4. Apply the new values: `docker compose up -d`.

## 5. First run

Open `http://localhost:8082`, log in with `ADMIN_PASSWORD`, open a movie,
press **Download**. Watch it go `searching → downloading → importing → ready`;
subtitles appear independently (`searching → syncing → translating → ready`).
Playback is available as soon as the media is `ready`.

## 6. VPN (kill-switch)

The base `docker-compose.yml` runs qBittorrent **without** a VPN. For the
kill-switch (qBittorrent shares gluetun's network namespace, so if the tunnel
drops, torrent traffic stops), fill the `VPN_*` / `OPENVPN_*` or `WIREGUARD_*`
values in `.env` (see <https://github.com/qdm12/gluetun> for your provider),
set `QBITTORRENT_URL=http://gluetun:8080`, and start with the override:

```bash
docker compose -f docker-compose.yml -f docker-compose.vpn.yml up -d
```

Verify the tunnel: `docker compose exec gluetun wget -qO- https://ipinfo.io/ip`
must print the VPN's address, not yours. Incoming peers can only reach you
through the provider, so enable a forwarded port at the provider if you want
better peer counts.

## 7. Hardware tiers

| Tier | What you get |
| --- | --- |
| **CPU-only** (default) | Playback is a remux or direct play (negligible CPU). Quality profiles prefer H.264 so nothing needs a software transcode. Subtitle sync takes ~1 min/film; Whisper uses the `small` model on CPU (slow, optional — `TRANSCRIPTION=off` disables it). |
| **GPU** | Hardware transcode for HEVC in Jellyfin; Whisper `large-v3` on CUDA (best for Korean). Whisper yields the GPU while Jellyfin is transcoding. |

The tier is detected automatically (`HARDWARE_TRANSCODE`) and can be overridden
in **Settings → Capability tier**.

**Enable the GPU** (NVIDIA only): install the NVIDIA Container Toolkit, then

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d
```

and set `HARDWARE_TRANSCODE=true`; also enable NVENC in Jellyfin (*Dashboard → Playback → Transcoding*). The worker's CUDA path additionally
needs the CUDA 12 cuBLAS/cuDNN libraries inside its image (see the notes in
`docker-compose.gpu.yml`); without them Whisper falls back to the CPU or ends
the generation step with a `detail` — a subtitle is never lost. Combine overrides with `-f` as needed (`-f docker-compose.vpn.yml`
too).

## 8. Open it on the TV

The TV's browser must reach `http://<server-LAN-IP>:8082`.

### Linux

Docker publishes `APP_PORT` on all interfaces. Open the port in your firewall
if you use one (`ufw allow 8082/tcp`) and browse to the server's LAN IP.

### Windows + Docker Desktop

On many Windows setups Docker Desktop publishes the port **only on
`localhost`**, and its own inbound firewall rules ("Docker Desktop Backend",
action *Block*) stop LAN clients. Symptom: the app works at
`http://localhost:8082` but the TV (and another PC) cannot load
`http://<LAN-IP>:8082`.

The fix is `tools/lan-proxy.mjs`: a zero-dependency Node proxy that listens on
the LAN and forwards to the localhost port, streaming video `Range` requests
and tunnelling the WebSocket.

```powershell
node tools\lan-proxy.mjs 8083 8082    # listen on 0.0.0.0:8083 → 127.0.0.1:8082
```

TV URL: `http://<LAN-IP>:8083` (find the IP with `ipconfig`). Allow the port
through Windows Defender Firewall for the **Private** profile.

**Run it automatically** (elevated PowerShell, from the repo):

```powershell
powershell -ExecutionPolicy Bypass -File tools\windows\install-lan-proxy.ps1
# options: -ListenPort 8083 -TargetPort 8082   |   -Uninstall
```

This registers a Scheduled Task that starts at logon and restarts on failure,
and adds an inbound firewall rule for the proxy port (Private + Domain
profiles only). To use a real Windows service instead, with
[NSSM](https://nssm.cc):

```powershell
nssm install CinemaLanProxy "C:\Program Files\nodejs\node.exe" "C:\projectjs\cinema\tools\lan-proxy.mjs" 8083 8082
nssm set CinemaLanProxy Start SERVICE_AUTO_START
netsh advfirewall firewall add rule name="Cinema LAN proxy" dir=in action=allow protocol=TCP localport=8083 profile=private
nssm start CinemaLanProxy
```

Also make the stack itself start with Windows: enable *Docker Desktop → Start
Docker Desktop when you sign in*; the containers use `restart: unless-stopped`.

> The proxy has no authentication of its own; the app's login still protects
> everything. Do not expose it beyond your home network.

### Windows notes

- Docker Desktop must have the `MEDIA_ROOT` drive enabled under
  *Settings → Resources → File sharing*. Use forward slashes
  (`MEDIA_ROOT=X:/Cinema`).
- Hardlinks work when `torrents/` and `media/` are on the **same drive** (the
  tested setup). Bind-mounted Windows drives are slower than WSL2's own
  filesystem for huge files; running the whole project inside WSL2 is the
  fastest option if you prefer it.
- Env vars exported in a WSL shell do **not** reach `cmd.exe`/Docker Desktop:
  put overrides in `.env` or use `cmd.exe /c "set X=1&& docker compose …"`.
- HLS segments go to a Docker volume on purpose (`jellyfin-transcode`); on a
  bind mount every play start would wait ~15 s.

## 9. Operations

| Task | How |
| --- | --- |
| Disk, free-space guard, quality profile, subtitle languages | **Settings** screen |
| Delete a movie (media + subtitles + torrent) | **Library → Delete** (tap twice) |
| Subtitle offset wrong | In the player: subtitle menu, ±0.5 s, *Reset* |
| No subtitles found | Detail screen → **Search subtitles again** |
| Logs | `docker compose logs -f backend worker` |
| Update | `git pull && docker compose up -d --build` |
| Back up | `DATA_ROOT` (database, configs); media is re-downloadable |

## 10. Acceptance checklist (end to end, on the TV)

Run once after installing; this is the Phase 1 definition of done.

- [ ] TV opens the app URL and the login works with the pointer remote.
- [ ] Dashboard shows new releases; **Browse** with country `KR` + genre Thriller lists
      results.
- [ ] Open a movie, **Download**: states advance to `ready`.
- [ ] The torrent leaves through the VPN (section 6) — only if you use it.
- [ ] Playback starts within a few seconds; seeking to the middle resumes fast.
- [ ] Subtitles appear over the picture and stay in sync after seeks; ±0.5 s
      and *Reset* work; *Off* hides them.
- [ ] A film with no subtitles ends with an "(auto)" track (translated or
      generated).
- [ ] With `TORRENT_AFTER_IMPORT=remove`, the torrent disappears from
      qBittorrent after import and the movie still plays.
- [ ] **Settings** shows disk usage; **Library → Delete** frees the movie.
- [ ] After a reboot the stack and the LAN proxy come back by themselves.

## 11. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| TV cannot load `http://<ip>:8082`, localhost works | Windows + Docker Desktop (section 8): use `lan-proxy`. |
| Request answers `507 insufficient_storage` | Free space is below `MIN_FREE_GB`; lower it in Settings or free disk. |
| Jellyfin returns 401 to the backend | Wrong/missing `JELLYFIN_API_KEY` (Jellyfin 12 only accepts the API key header). |
| Download stays `searching` / `no-torrent-found` | No Prowlarr indexer has the release, or the quality profile rejects every candidate. |
| qBittorrent shows 0 peers behind the VPN | The VPN provider is not forwarding a port. |
| Worker logs `opensubtitles source is disabled` | The three `OPENSUBTITLES_*` values are not all set. |
| Subtitles stay `pending` | The worker is down (`docker compose ps`) or quota is exhausted (it retries after the reset). |
