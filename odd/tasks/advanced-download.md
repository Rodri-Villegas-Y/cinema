# Cinema — Advanced download and audio track selector

Choose which release to download (instead of always the automatic pick) and
switch audio tracks while playing. Branch `feat/advanced-download`. Workers
read this file until `## Log`, plus `AGENTS.md` and `docs/ARCHITECTURE.md`,
before starting a task. Builds on `odd/tasks/cinema-themes-ux.md` (T8 upgrade).

## Specs

- **S1 — Advanced download.** "alguna opcion download avanzado donde uno pueda
  seleccionar cual version bajar" — "al tener una descarga avanzada ya puedo
  seleccionar si quiero la 720p por ejemplo esa viene con audio original vs la
  1080p q es default si la descarga es la normal."
- **S2 — Audio track selector.** "si agregar en el reproductor el manejo de
  cambiar pista de audio de la pelicula, porq podria ser multi lenguaje y la
  lista origina es la 2da por ejemplo."

## Tasks

| ID | Specs | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1 | Release picker for a new download: backend lists candidate releases (resolution, source, codec, size, seeders, language tags from the name) and starts the download with the chosen one; Detail "Advanced download" UI | done | — |
| T2 | S1 | The same picker on a movie that already has a file: choose any release (also a lower resolution) to replace the current one, reusing the T8 safe swap; no "strictly better" restriction when the user chooses | done | — |
| T3 | S2 | Player audio track selector: list the audio streams Jellyfin reports (language, codec, channels), switch track mid-playback (renegotiate with `AudioStreamIndex`, keep position), remember the choice; defaults stay as today | done | — |

## Log

- **L1** — User request (verbatim): "vale si se nota un poco al cargar o mover
  la barra de desplazamiento de la reproduccion y esto es por el 4K entonces?
  tengo una duda porque la peli que te dije q ahora se puede ver estaba en
  idioma portuges asiq la borre porq el idioma original es ingles hablo del
  audio. pero no me fije si esa peli tendria otras pistas de audio. ahora baje
  una koreana movie/51608 y tiene audio en ingles y no original koreana.
  ejemplo esta peli tiene 2 release y si la 720p es la quetiene odioma original
  no puede descargar porque siempre tomara la 1080p q esta solo en ingles.
  como se podria controlar si una peli tiene mucho release y justo la mejor no
  tiene el audio original. que recomiendas alguna opcion download avanzado
  donde uno pueda seleccionar cual version bajar que dices?" — then, choosing
  between options A (advanced download), B (audio check after download), C
  (language preference), D (resolution cap): "yo creo que solo A, ya que al
  tener una descarga avanzada ya puedo seleccionar si quiero la 720p por
  ejemplo esa viene con audio original vs la 1080p q es default si la descarga
  es la normal. si agregar en el reproductor el manejo de cambiar pista de
  audio de la pelicula, porq podria ser multi lenguaje y la lista origina es la
  2da por ejemplo."
- **L2** — Option A as proposed and accepted: a button on the detail screen
  that lists the available releases with resolution, source, codec, size,
  seeders and the language tags that can be read from the name; the user picks
  which one to download; it also serves "Look for a better version". Not in
  scope (user: "solo A"): audio check after download, language preference
  setting, resolution cap.
- **L3** — Context: playback of 4K H.265 10-bit MKV is slow to start and to
  seek because Jellyfin transcodes it to H.264 on the fly (first segment ~29 s).
  Today the app never reads audio languages: release choice ignores them and
  the player has no audio selector (the HLS URL carries a fixed
  `AudioStreamIndex`). Uncommitted fix carried on this branch's working tree:
  playback re-resolves the Jellyfin item id per session (`backend/src/playback.ts`).
- **L4** — T1 done. `GET /api/library/releases?tmdbId=` returns every
  candidate of the same indexer search the request flow runs (the indexer
  `search` gained an `includeRejected` option, a separate cache entry), best
  first by the item's saved else default quality profile, with
  `recommended: true` on the release `pickRelease` would take and
  `eligible: false` + `rejectedReason` on the always-rejected ones. The only
  handle in the payload is `id` (the lowercase info hash): no magnet, no
  Prowlarr proxy url with its api key, no download url. `ParsedRelease` gained
  `languages: string[]` (readable labels: `Multi`, `Dual audio`, `Korean`,
  `Spanish`, `Portuguese (BR)`…), read only from the tag part of the name —
  the tokens after the title cut plus bracket contents, so
  `The.English.Patient` stays language-free — and never used by ranking:
  `parseRelease`'s old fields were diffed against the previous implementation
  over 24 real names with 0 differences. `POST /api/library/request` accepts
  an optional `releaseId`: the magnet is resolved server-side from a fresh
  (short-cached) `includeRejected` search, an unknown id answers `404
  release_not_found` before anything is stored, a rejected-by-profile release
  can still be chosen, and the flow without `releaseId` is unchanged
  (free-space 507 and the L53 no-op included). Web: `web/src/lib/releases.ts`
  (labels/size/swarm notes) + `ReleasePicker` dialog reusing the remove
  dialog's `scrim`/`dialog`/`rmopts` markup, so Classic/Biomech/Videoclub need
  no new theme block beyond the videoclub pill contrast; the Detail button is
  a regular-size `btn` next to *Download* and only on a movie that is not
  playable. Replacing a `ready` movie's file stays T2.
- **L5** — T2 done. `POST /api/library/:itemId/upgrade` takes an optional
  `{ releaseId }`: the candidate is resolved server-side from the same
  `includeRejected` (short-cached) search the picker listed — reusing T1's
  resolution, now `findReleaseById` in `backend/src/releases.ts` — and the
  strictly-better filter is skipped, so a lower resolution or a
  profile-rejected release starts the run on purpose. An unknown id answers
  `404 release_not_found`, the torrent the file plays today answers
  `409 already_current` (`sameInfoHash`, case-insensitive); both change
  nothing, and every existing guard (atomic claim, `ready`-only 409, archived
  404, free-space 507, `upgrade_in_progress`) sits in the same order as
  before. The event reads `Chosen version: <title> (<quality>)`; without a
  `releaseId` the route is unchanged (`no_better_release` included).
  `GET /api/library/releases` gained an additive `current: boolean`, true on
  the row whose info hash matches the item's stored `selectedInfoHash` — only
  when the item actually has a file, so the hash of a failed attempt is not
  called current and stays chooseable for the retry.
  Web: `web/src/lib/releases.ts` gained `currentRelease`, `resolutionRank`,
  `replacementNote` ("Lower resolution than your current file") and
  `replacementRows` (marks the current row, composes the muted notes); the
  shared `ReleaseRow` gained `current`, and `isSelectable` refuses it.
  `ReleasePicker` takes `replaceItemId` — replace mode copy, *Current* pill,
  no "the normal Download would take" line, confirm *Replace with this
  release* — and posts `api.upgradeItem(itemId, releaseId)`. `DetailScreen`
  adds the regular-size *Choose another version* button next to *Look for a
  better version* and reuses the `upgrade` state/`upgradeLabel` progress bar;
  `.relpill--current` is a theme-variable pill, so Classic/Biomech/Videoclub
  need no extra block. Design note: the upgrade *fallback* chain in
  `downloads.ts` still applies the strictly-better rule when the chosen
  release stalls (it never downgrades the file, and the old file stays
  playable), so a stalled choice is retried on a better release instead of a
  lower one. Tests: 11 new HTTP tests + the listing `current` flag, one swap
  test for a lower-resolution file, `releases.test.ts` and `api.test.ts`.
  Full run: backend 598 passed (2 skipped), web 327 passed.
- **L6** — Found while reviewing T2: `candidateDto` (the `selected` field of
  `POST /api/library/request` and `/upgrade`) returned the indexer
  `downloadUrl`, which for Prowlarr carries its api key. No web code used it.
  Removed from the DTO and pinned by a test ("never echoes the indexer
  download url when a release is chosen").
- **L7** — T3 done (S2). Backend: `jellyfin.playbackInfo` returns
  `audioStreams` (every `MediaStreams` entry with `Type = Audio`: `Index`,
  `Language`, `Title`, `DisplayTitle`, `Codec`, `Channels`, `IsDefault`) and
  takes an optional `audioStreamIndex`, which it sends as Jellyfin 12's
  `AudioStreamIndex` in the PlaybackInfo body — the key is absent when no
  track is chosen, so the request stays byte-identical to before.
  `getStream(itemId, capabilities, audioStreamIndex?)` answers
  `audioTracks: [{ index, language, label, codec, channels, isDefault }]` and
  `selectedAudioIndex` (the requested one, else Jellyfin's default stream,
  else the first, else `null`). Labels come from `DisplayTitle` → `Title` →
  language name → `Track <index>`; a candidate containing `/`, `\`, a drive
  prefix or `://` is refused, so a misconfigured library can never leak a path
  the way the T17 rule requires. A requested index that is not in the list
  answers `400 invalid_request` (the routes' PlaybackError mapping gained the
  400 case) and changes nothing. A requested **non-default** track forces HLS
  even for a direct-playable MP4 — `<video src>` always plays the file's own
  default track — while a requested default track takes the normal decision
  (direct included). The index is also appended to the proxied URL when
  Jellyfin leaves it out of its session. Web: `lib/audio-tracks.ts` holds the
  pure logic (language names for 2- and 3-letter codes, channel labels,
  track/detail text, `defaultAudioIndex`, `resolveAudioIndex` for a remembered
  index the file no longer has, and the per-movie storage key
  `cinema.player.track.<itemId>` with the usual guarded `localStorage` — note
  the volume preference already owns `cinema.player.audio`), all unit tested
  in `web/test/audio-tracks.test.ts`. `AudioMenu` reuses the CC menu's
  `player__slot`/menu/item rules through grouped selectors (plus a two-line
  label/detail row and a *Default* pill), so Classic/Biomech/Videoclub need no
  new theme block; the control does not exist for a single-track file. In the
  player, a switch captures `{ currentTime, playing }` and negotiates again
  (`startPlayback(itemId, capabilities, index)`), then restores the position
  at `loadedmetadata` (direct/native) or `MANIFEST_PARSED` (hls.js) — the
  subtitle timeline map is rebuilt for the new session and the volume/mute
  live on the element, untouched — showing “Switching audio…” in the spinner
  meanwhile. A failure falls back once to the track that was playing (the
  stale remembered index is forgotten) and then shows the existing error
  notice; the notice is separate from the fatal `status` so the film keeps
  playing. Deliberate test change: the T9d direct-delivery test asserted the
  exact response body, which now also carries `audioTracks` and
  `selectedAudioIndex`; the URL, the delivery and the request body are
  unchanged and pinned by a new byte-identical test. Not verified without a
  real multi-audio file: that Jellyfin's live transcode session honours
  `AudioStreamIndex` end to end (the mocked fetch only echoes it), that
  hls.js' seek at `MANIFEST_PARSED` lands exactly on the TV, and the look on
  the reference TV (the menu inherits the CC styling). Tests: 15 new backend
  HTTP/unit tests, 22 new web tests (`audio-tracks.test.ts` + `api.test.ts`).
  Full run: backend 614 passed (2 skipped), web 349 passed.
- **L8** — Close: full suites green on `bc3ba8f` (backend 614 passed / 2
  skipped, web 349 passed, typechecks + build OK). Deployed to the local Docker
  and probed live: `/api/library/releases?tmdbId=51608` lists the 1080p
  (recommended, current) and the 720p; `/api/playback/:id/start` returns
  `audioTracks` / `selectedAudioIndex` for the ready movies (all have a single
  track today, so the selector stays hidden). Native assess: medium,
  `reviewDue` false (under budget), no review started. Not verified: an audio
  switch on a real multi-audio file, the picker/selector in the browser with
  a session, and the TV. Limitation: release names rarely state audio
  languages, so the picker shows language tags only when the name has them.
- **L9** — User (verbatim excerpts): "creo q esta mal cambiar de inmediato al
  default en especial cuando el default ya tiene error de import_failed [...]
  talvez cuando se utiliza advanced download que no haga esta logita de cambiar
  de realese ya que es una opcion manual, en el download normal si no hay
  problema que lo haga." Findings: (a) `import_failed` was a bug: for a
  single-file torrent qBittorrent's `content_path` is the video itself and
  `listFiles` scanned it as a folder (`ENOTDIR`, seen live on three movies);
  (b) "No peers answered in 180 s" means no file list arrived in that window,
  not that the swarm is dead; (c) choosing a release while an automatic run was
  still waiting was ignored and then overwritten by that run. Decisions: a
  chosen release (migration v16, `selected_manual`) waits without limit, across
  restarts, and replaces a live run; a chosen upgrade (`upgrade_manual`) does
  not fall back but keeps the timeouts, because it would block later upgrades.
  Known limit: once a chosen release is `downloading`, re-requesting is still a
  no-op (invariant), so switching means removing the movie first.
- **L10** — User (verbatim): "lo ideal seria que la barra de proceso siempre
  este visible, si despues se cae los peers y no hay conexion lo que sea la
  barra de proceso no se pierde se muestra siempre entones el usuario sabe q
  esta descargando la peli". Live finding (*Blood-C: The Last Dark*): ~99 % was
  on disk since Dec 23; every hourly retry re-hashed it (`checkingDL`, logged
  as 25/50/75 % "download"), then the first `stalledDL` poll dropped the
  torrent before any peer could connect. Decisions: checking is never progress
  (it also reaches 100 % on an incomplete file, which would have imported it);
  `stalledDL` gets the stall timeout since the last data (deliberate change of
  7 tests); migration v17 stores the most complete partial download so the bar
  survives stalls, failures, restarts and the search for another release.
