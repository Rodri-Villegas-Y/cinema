# Orphan torrent cleanup

Files under `LIBRARY_DIR/torrents` that no library item needs are never removed.
Settings gets a preview plus a confirmed cleanup. Branch: `feat/orphan-torrent-cleanup`.

## Specs

- **S1 — What is an orphan.** A top-level entry of `LIBRARY_DIR/torrents` that no
  protection rule (S2) covers.
- **S2 — Protected entries.** An entry is protected when any of these holds:
  1. It holds the data of a qBittorrent torrent that is *needed*: its hash is the
     `selected`, `upgrade` or (item not `ready`) `partial` hash of any item, archived
     ones included; or it belongs to a live download session (its hash, or a hash
     it already tried); or its category is not ours (`movies`).
     The entry is the first path segment of `content_path` below the torrents
     directory. When `content_path` is empty or is the save path itself, use the
     first segments of the torrent's file list, and also the torrent's name.
     A trailing `.!qB` is ignored when comparing.
  2. It is the first segment of an item's `downloadPath` / `upgradeDownloadPath`.
  3. It is the kept partial data of an unfinished item: a stalled download
     leaves qBittorrent but keeps its files so the automatic retry resumes
     them. `kept_entries` (migration 18) accumulates the entries of every
     media release that left partial data: the first segment of
     `content_path`, or of the file list when there is no root folder. When
     they cannot be determined as a stalled torrent leaves, the item's title is
     reported in `unresolvedPartials`. An unreadable `kept_entries` fails
     closed (S3). A completed download or a removal clears it. Upgrades are
     never retried, so their leftovers stay orphans.
  4. Its normalised name (lower case, runs of non-alphanumerics collapsed, a
     video extension optional) equals the `partialTitle` of an unfinished item,
     or its `selectedTitle` while the selected torrent is not in qBittorrent.
     An older row (no `kept_entries`) whose `partialTitle` matches nothing and
     whose hash is not in qBittorrent is reported in `unresolvedPartials`.
- **S3 — Fail closed.** qBittorrent unreachable, or any lookup failing → nothing is
  deleted, `503 {"error":"unavailable"}`.
- **S4 — API** (session required).
  - `GET /api/storage/orphans` → `{ orphans: [{ name, bytes, active }],
    reclaimableBytes, unresolvedPartials: string[] }`, biggest first. `active` =
    an unneeded torrent still in qBittorrent uses it. Files that are hard links
    (`nlink > 1`) do not count in `reclaimableBytes`. Read-only.
  - `POST /api/storage/orphans/clean` with `{ names: string[] }` (at least one) →
    `{ deleted: string[], failed: string[], freedBytes }`. Orphans are recomputed
    before each name is deleted; only names that are *still* orphans are
    deleted, any other name is returned in `failed` and untouched. Malformed
    body → `400 invalid_request`.
- **S5 — Deleting.** The entry is measured, then checked again. Unneeded
  torrents using it are removed from qBittorrent first, **without** files.
  Unless a download started meanwhile, the entry is renamed inside `torrents/`
  and the renamed one deleted. If a torrent removal or the rename fails, the
  entry stays under its name and goes to `failed`; if the delete itself fails,
  its name is given back when free and it goes to `failed`. One failure does
  not stop the others. Never delete outside `LIBRARY_DIR/torrents/<entry>`;
  paths pass `resolveLibraryPath`; a symlink is never followed. `media/` is
  never touched.
- **S6 — Storage numbers.** `GET /api/storage` right after a cleanup reports the
  new sizes (the 60 s size cache is dropped).
- **S7 — Settings UI.** The Disk space section has a "Clean up leftover
  downloads" button. It opens a dialog listing each entry with a checkbox and
  its size, with select all / none. Everything starts selected except entries
  still active in qBittorrent, which are marked as possibly the only copy;
  nothing starts selected while `unresolvedPartials` is not empty. The
  total and the button follow the selection (disabled with none); only selected
  names are deleted, after confirming. It warns about `unresolvedPartials`.
  States: loading, nothing to clean, error, result (freed size, and what
  failed). A failed clean reloads the list; after a clean the focus moves to
  Close. A failed load never claims that nothing was deleted. Refresh the disk
  numbers afterwards.

## Tasks

- [x] T1 — S1-S6 backend: service, migration, routes, wiring, tests.
- [x] T2 — S7 web: api client, dialog, tests.
- [x] T3 — docs: AGENTS.md delete invariant, ARCHITECTURE.md.

## Log

- **L1 — Request (verbatim).** "si implementa en un nueva rama la solucion, en
  settings parace lo de espacio en disco [Image #1] talvez alli igual se pueda
  agregar un btn para limpiar torrent, huerfanaos que nose borraron antes nose. lo
  que vez tu? yo entiendo que cuando una peli esta bajando y la cambio por otra en
  advanced download y selecicona otra la que estaba bajando queda huerfanan? ahora
  lo bueno q se puede ver si estan descangando siempre se ve la barra, que
  suguieres? corrige si es asi. si baje una peli al 100% se borro el torrent y queda
  solo en media el archivo mkv, y bajo otro no hay torrent por lo tanto baja se
  borra cuando llega al 100% y lo rremplaza en media o no? que suguieres como
  manejarlo"
- **L2 — Live findings.** Comparing folder names with `download_path` alone is
  wrong: it is only set once a download completes, so five running downloads
  looked like orphans. `Hansel.and.Gretel.2007.x264.DTS-WAF` is the kept partial
  data of a `stalled` item whose torrent is not in qBittorrent (hence S2.3).
  `Dig Two Graves (2014) [720p]` still downloads in qBittorrent while its item
  waits for another chosen release (an unneeded, active torrent).
- **L3 — Decision.** Manual, previewed cleanup instead of an automatic sweep:
  the deletion cannot be undone and the user may keep own files there.
- **L4 — Implementation (T1-T3).** RED first: backend 13 failures plus the
  missing module, web the missing module. Then backend 775 passed, 2 skipped;
  web 520 passed; both typechecks and the web build pass. Not tried against the
  real qBittorrent or library, and the dialog was not looked at in a browser.
  Decisions, all towards keeping files:
  - a torrent's files are deleted by qBittorrent only when its data lies inside
    that one entry; otherwise it is removed without files;
  - a needed torrent whose `content_path` is outside `torrents/` also protects
    by name and file list (a wrong path mapping must not expose it), as do its
    `.<hash>.parts` file and a top-level symlink's target;
  - protection ignores case and a video extension in the legacy title match;
    matching the torrent to remove is case-sensitive;
  - symlinked entries are never listed; a `torrents/` that is itself a link
    lists nothing;
  - protection is read again before each deletion; if that fails, the rest goes
    to `failed`;
  - `torrent.info()` / `files()` now throw on a non-list answer instead of
    returning `[]`.
- **L5 — Verification and review fixes.** Regression tests with the real
  downloads service and a file-writing fake qBittorrent
  (`backend/test/torrent-cleanup-downloads.test.ts`): 11 of 15 failed first
  (second stalled release listed; rootless stalled files listed; `...` folder
  listed; no title match for `selectedTitle`; a download starting during
  measuring or torrent removal lost its files; a refused second torrent left
  the first one's files deleted). Web: 6 selection/message tests failed first.
  Then backend 790 passed, 2 skipped; web 523 passed. Decisions:
  - `partial_path` (never released) became `kept_entries`; the empty string in
    it marks data that could not be located;
  - torrents are removed without files and the entry is renamed, then deleted,
    which replaces the "confined" rule of L4;
  - besides the re-check after measuring, the needed hashes are compared again
    between the torrent removal and the rename, with no await in between;
  - a failed lookup is logged by error code only.
  Open: a release with no info hash is unprotected between being added and its
  hash being recorded; the dialog has no rendering test and was not seen in a
  browser.
- **L6 — Second verification.** No blocker or high finding left; the dialog was
  exercised in headless Chrome against a fake API, also at phone width. Fixed
  from it: nothing is preselected while a partial is unresolved (RED first), and
  long names no longer overflow the result text. A read-only preview against the
  real library listed 28 leftovers (49.9 GiB) and protected the 5 entries of
  unfinished items. Accepted: a download that starts within milliseconds of the
  rename of a leftover folder it reuses, under a name nothing recorded, can lose
  that data; a `failed` rename leaves the entry no longer marked active.
