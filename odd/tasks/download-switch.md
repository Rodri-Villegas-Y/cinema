# Download visibility and switching release

Show which release is downloading, say when nobody sends data, and let the user
change release while a download is running. Branch: `feat/orphan-torrent-cleanup`.

## Specs

- **S1 — Release name, detail page only.** On `/movie/{id}` the name of the release
  shows under the progress bar for a live download too, not only for saved data.
  Saved data keeps its text ("Downloaded so far from …"). Library cards never show
  a release name: only the bar, the size and the time left, also for saved data
  (today's "Downloaded so far from …" disappears from the cards).
  While a release is `searching` or `downloading`, saved data of a different
  release shows no bar at all (L5).
- **S2 — "Waiting for peers".** While a media download gets no data because nobody
  sends any (`stalledDL`) for 60 s or more, the status reads "Waiting for peers"
  instead of "Downloading", in the detail page and on the cards, with no time left.
  A torrent in qBittorrent's queue (`queuedDL`) reads "Queued". It goes back to
  "Downloading" when data arrives. This is display information beside the progress:
  the stored media state does not change.
- **S3 — Switch while downloading (reversible, L6).** Choosing another release in
  Advanced download while the item is `downloading` switches to it. `POST
  /api/library/request` with a `releaseId` whose release differs from the current
  one STOPS the current torrent in qBittorrent (one with no metadata and no data
  is removed, without files), records its entries in `kept_entries`, remembers it
  on the item (`previous_releases`: hash, title, quality, fraction; never a magnet
  or URL) and starts the chosen one. A replaced run still `searching` is treated
  the same. Unchanged no-ops: no `releaseId`; the same release; `importing`;
  `ready`. An unknown `releaseId`, not enough space, an indexer failure or a
  torrent that cannot be stopped leaves the running download as it was (the old
  torrent is started again). If the download completes while the request is being
  resolved, nothing is switched.
  Previous releases are always offered by the picker, first, as "Previous
  release" with their percentage, even when no indexer lists them or the search
  fails. Choosing one resumes its torrent with no add and no peers needed, or
  adds it again when it left qBittorrent. A release at least half on disk is not
  stopped by the free-space guard. While the item is not `ready`, previous
  torrents and entries are never orphans and never started, stalled or polled,
  also after a restart. The picker is reachable while downloading and says the
  current download is paused and can be chosen again until the new one is ready.
- **S4 — Old files go when the new one is ready.** Once a movie is `ready`, the
  stopped torrents of its previous releases are removed, then the entries in its
  `kept_entries` that nothing needs are deleted through the cleanup service with
  all its protections, and both columns are cleared. What another item needs
  stays. A failed cleanup never affects the movie: it stays `ready` and the
  leftovers show up in the Settings cleanup. Removing the movie from the library
  removes previous torrents like the selected one, in full and partial removal.

## Tasks

- [x] T1 — S2-S4 backend and tests.
- [x] T2 — S1-S3 web and tests.
- [x] T3 — docs: AGENTS.md invariants (re-request no-op, deletes), ARCHITECTURE.md.

## Log

- **L1 — Proposal the user accepted.** (1) always show the release name under the
  bar; (2) "Waiting for peers" instead of "Downloading" when no data arrives; (3)
  change release during a download, the previous one leaving qBittorrent and its
  files deleted only when the new one finishes.
- **L2 — User (verbatim).** "si me gusta, pero el 1 solo en el detalle de la peli
  no en el lybrary para q no sea tan grande solo barra ej: [Image #1] asi esta bn
  en library, [Image #2] hansel y gretel mucho texto en library por eso solo en
  eldetalle movie/{id}"
- **L3 — Live case.** Blood-C: 98.8 %, no seeds for a day, chosen by hand, so it
  waits for ever as "Downloading" and a request for another release is ignored.
- **L4 — Implementation (T1-T3).** RED first: `download-switch.test.ts` backend
  18 failed / 5 passed; web 10 failed / 1 passed against the base sources. Then
  backend 816 passed, 2 skipped; web 535 passed; both typechecks and the web
  build pass. Not tried against the real qBittorrent or library, and the UI was
  not looked at in a browser. Decisions:
  - `Downloads.switchRelease` writes nothing until the torrent is removed; the
    poller skips the item meanwhile. A second switch to the same release is a
    no-op, to another one (or while a stalled torrent is being removed) `409
    download_busy`; removal or lookup failure is `502 torrent_delete_failed`;
  - a torrent already at 100 % but not polled yet is not switched;
  - a media run replaced while `searching` keeps its files and records them
    when the torrent has a file list and the movie stays in the library (was:
    deleted unless it held the saved partial data);
  - `kept_entries` now survives `importing`. Cleanup runs after the import and
    the column is cleared even if it fails; a `ready` item's entries protect
    nothing, so leftovers (also after a crash) are ordinary orphans;
  - the old release's progress is saved as partial data on a switch, so the
    detail page may show "Downloaded so far from …" until the new one reports;
  - an automatic pick no longer overwrites an item that another request moved
    on while the indexer was searched.
- **L5 — User (verbatim).** "[Image #1] aca cambie el release y dice searching
  correcto, pero la barra dberua salir causa confusion". The 99 % bar of the
  replaced release stayed beside "Searching": it is now hidden until the new run
  gives up. RED first (`library.test.ts`).
- **L6 — User (verbatim).** "el tema que a esa peli le cambie el release a otro, y
  en download avanzado no parece ahora el de OFT talvez la quitaron". Confirmed
  live: no indexer lists the OFT release any more, so S3's "switching back
  resumes its data" cannot be done. Even with its hash, a magnet without peers
  never gets metadata, so qBittorrent could not recheck the files either. To fix
  after the running verification: a switch stops the old torrent instead of
  removing it, and the picker always offers the previous release.
- **L7 — L6 fix and verification findings.** RED first: backend 33 failed / 804
  passed / 2 skipped, web 9 failed / 534 passed. Then backend 837 passed, 2
  skipped; web 543 passed; both typechecks and the web build pass. Not tried
  against the real qBittorrent or library, nor looked at in a browser.
  - Switching stops instead of removing; migration 19 `previous_releases`. A
    switch is refused with `502 torrent_pause_failed`; an old torrent that
    cannot be started again is retried by the poller (in memory only);
  - the release of the saved partial progress is offered as previous too, so an
    item switched or stalled before migration 19 still lists it;
  - automatic fallback never picks a release the user switched away from;
  - `overtaken()` gives way only to `ready`/`downloading`/`importing` or a
    release chosen by hand, so a plain Download survives a retry that gave up;
  - a torrent without a root folder imports only its own file list; unknown
    files fail with `files_unknown` (an upgrade keeps its download). Such a
    failed media import is retried by the automatic retry;
  - dialog errors in the Videoclub theme are dark red on the paper panels;
  - `ready` clears `previous_releases` even if the cleanup fails; leftover
    torrents then show in Settings as active entries.

- **L8 — Verification against a real qBittorrent 5.3.1** (throwaway container).
  A 97.5 % release without peers was paused, switched away from and resumed at
  97.5 % with no re-add and identical bytes. One high finding, fixed RED first: a
  plain Download that resumed a paused release removed its torrent when it
  stalled; `stall()` now pauses a remembered release again. Known and accepted
  (narrow): the backend dying between the stop and the row update leaves the item
  `downloading` with a paused torrent (switching recovers it); two movies sharing
  one torrent; a previous release cannot be chosen while TMDB is down.
