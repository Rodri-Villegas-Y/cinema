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
| T3 | S2 | Player audio track selector: list the audio streams Jellyfin reports (language, codec, channels), switch track mid-playback (renegotiate with `AudioStreamIndex`, keep position), remember the choice; defaults stay as today | pending | — |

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
