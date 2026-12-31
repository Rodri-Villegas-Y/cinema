# Next steps

Where to pick up. Written 2026-12-29. Delete an entry once it is done.

## State

- Released in `v2.3`: the Watched view (`/watched`): KPIs, one poster carousel per
  release year drawn on scroll, and a movie dialog. Specs and decisions:
  [watched-shelf.md](watched-shelf.md). Applies migrations 20 and 21; the first
  overview after 21 refetches every watched movie from TMDB once. Known: a movie
  TMDB cannot resolve is asked again on every load.
- Released in `v2.2`: compact player controls, audio and subtitle panels, and the audio
  switch fix. Specs, decisions and known low issues:
  [player-controls.md](player-controls.md). Not tried on the TV or a real phone yet.
- Released in `v2.1` (merged into `main`): `ed4e054` (leftover
  cleanup in Settings) and `c2b553b` (switch release while downloading). Specs and
  decisions: [orphan-torrent-cleanup.md](orphan-torrent-cleanup.md),
  [download-switch.md](download-switch.md).
- To deploy: `docker compose up -d --build backend` (applies migration 19).
  Database copy from before it: `data/backups/cinema-before-migration-19.db`.
- Not tried yet: a paused torrent after qBittorrent itself restarts; the new
  screens on the TV.

## 1. Wrong movie downloaded for a similar title (bug, next)

TMDB 138665 is *Perfect Number* (용의자X, 2012), but its es-ES title is "The
Suspect", so the automatic pick took `The Suspect 2013 1080p VIKI WEB-DL`, another
Korean film. Cause: `backend/src/indexer.ts` (~252-263) matches any known name,
the localized one included, and accepts the year ±1.

Ideas, to be decided:

- without a TMDB/IMDb id on the release, require the exact year when only the
  localized title matches;
- prefer releases matching the original or English title;
- after the import, compare the duration with TMDB's. It would not have caught
  this case if both films last about the same, so it is only a complement.

The library still holds the wrong video for that movie, and its subtitles were
generated from it: choose the right release (`Yong-eui-ja X (2012)`, YTS) with
"Choose another version", then regenerate the subtitles.

## 2. "Import anyway" for nearly complete downloads (feature, proposed)

For a stuck download above ~95 %, import it as it is after telling the user which
minutes are missing. Blood-C (OFT, 98.8 %) had 6 holes, 81 s in total, found by
looking for gaps over 0.5 s between video packet timestamps (`ffprobe`). Black
Money (블랙머니) was at 95.6 % with no seeds.

## 3. Small follow-ups from the last review

- A failed pause is only logged: the old release may keep downloading in the
  background (`abandon` and `stall` in `backend/src/downloads.ts`).
- Backend restart in the middle of a switch: the item can stay `downloading` with
  a paused torrent. Workaround: choose another release.
- Advanced download shows only the previous releases when the indexer or TMDB
  fails, without saying so (`GET /releases`); and one cannot be chosen while TMDB
  is down.
- The free-space guard is skipped for a previous release by its recorded
  percentage, even if its data was deleted by hand in qBittorrent.
- One failed read of the file list fails the import of a torrent without a root
  folder (`files_unknown`); an upgrade is then given up. It should wait and retry.
- The error behind `torrent_pause_failed` is not logged.
- Cleanup: runs are not serialized (a temporary `.cleanup-…` entry can be listed),
  and it is slow with hundreds of torrents of other categories.

## 4. Housekeeping

- The Prowlarr API key was printed in an assistant session on 2026-12-29:
  regenerate it if that chat is shared.
