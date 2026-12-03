# Cinema — Themes and UX round 2

Selectable visual themes (Settings) plus a batch of Browse / Detail / Library /
Player UX changes. Branch `feat/themes-ux`. Workers read this file until
`## Log`, plus `AGENTS.md` and `docs/ARCHITECTURE.md`, before starting a task.

## Specs

- **S1 — Selectable themes.** "me gustaria hacer un cambio de design, que en
  settings se pueda realizar un cambio template y puede tener n disenos.
  ejemplo /docs debe 2 imagenes podrias crear un artifact para validar
  primero." References: `docs/biomecanic-alien.png`,
  `docs/video-club-retro.png`.
- **S2 — Download progress.** "Al downloading agregar barra de proceso de
  cuanto queda por descargar."
- **S3 — Separate badges.** "Manejar los badge de estados In Library Ready
  Subtitles ready  por badge seperados."
- **S4 — Persistent Browse filter.** "Filtro del browser sea persistente, al
  ingresar a mirar una peli al pinchar back vuelve a la pagina 1."
- **S5 — Library posters.** "La vista Library tambien utilice imagenes de las
  pelis."
- **S6 — Library toggle.** "Agregar btn para agregar a library, que sea
  independiente de download, desde el browser igual se puede agregar a la
  library con un btn de +  (que funcione tambien para quitar de library)."
- **S7 — Remove asks what to delete.** "Al quitar de library debe preguntar si
  se desea eliminar media (full =video, subtitles, seleccionar que borra ya
  que los subtitulos si fueron creados desde IA o transcribidos son utiles
  mantener."
- **S8 — Download again.** "Para que sirve el download again? para bajar una
  nueva version?. por si su momento se descargo en 720p y ahora esta
  disponible en 1080p?." (open decision, see Log)
- **S9 — No Browse button on detail.** "quitar btn browser al estar en
  /movie/{id} porque ya esta el btn en el menu arriba es redundate y asi
  quitamos espacio."
- **S10 — Original title.** "Agregar /movie/{id} nombre original de la peli
  abajo del nombre actual. Título original: {name original} como lo hace
  IMDB."
- **S11 — Runtime.** "Agregar duracion de la peli en dato en /movie/{id}."
- **S12 — Drop the shortcut.** "quitar el korean thriller en filtros de
  browser, entiendo que es como un shortcut pero mejor quitar."
- **S13 — Year range.** "agregar rango de years en el filtro."
- **S14 — Main cast.** "Agregar reparto principal en /movies/{id}."
- **S15 — Collapsed synopsis.** "La sinopsis que este mostrando por default
  una parte con .... y que este en botoncito de mostrar mas y alli muestra
  todo."
- **S16 — Cast filter.** "agregar filtro por actores/actrices."
- **S17 — Director filter.** "agregar filtro por director/directora."
- **S18 — Player navigation.** "en vista /watch/{id} agregar btn back que
  retorne al movie/{id} de esa peli en watch, quitar el btn library en
  /watch/{id} porque esta arriba en el menu."
- **S19 — Watched.** "TMDB puede almacenar en mi cta si la pelicula la vi?
  ejemplo agregar un check de VISTO  y muestra un badge con un icono de ojo
  indicando que la vi, pero esa info puede quedar en TMDB o queda a nivel de
  cinema?." (open decision, see Log)

## Tasks

| ID | Specs | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1 | inline — design artifact `design/cinema-themes/` for validation | done | bc40f5f |
| T2 | S4, S12, S13, S16, S17 | Browse: page+filters in URL, drop KR shortcut, year range, cast/director filters (backend catalog + TMDB person search + web) | done | b714206 |
| T3 | S9, S10, S11, S14, S15 | Detail: original title, runtime, main cast, director, collapsible synopsis, drop Browse button (TMDB `append_to_response=credits`) | done | cb9c6b0 |
| T4 | S18 | Player: back to `/movie/{tmdbId}`, drop Library button | done | cb9c6b0 |
| T5 | S5, S3 | Library: posters (persist `poster_path`), separate badges | done | 10a460d |
| T6 | S2 | Download progress bar (progress readable over REST, not only `/ws`) | done | 10a460d |
| T7 | S6, S7 | Library membership independent of download; `+`/remove toggle; remove dialog choosing what to delete (Risk: item 1, deletes stored data) | done | 47aece3, 1fc25db |
| T8 | S8 | Download again → per decision | done | 8561692, b19839a, 59ccaf5, 02a05c2 |
| T9 | S19 | Watched mark + eye badge → per decision | done | 8561692 |
| T10 | S1 | Settings → Appearance theme picker; registry + per-theme tokens and component styles (per `design/cinema-themes/`); the user's real backgrounds shipped as hashed assets | done | 61de6f2 |

## Log

- **L1** — User request (verbatim): "me gustaria hacer un cambio de design,
  que en settings se pueda realizar un cambio template y puede tener n
  disenos. ejemplo /docs debe 2 imagenes podrias crear un artifact para
  validar primero. adicionalmente con este cambio ay algunas UI/UX
  adicionales: Al downloading agregar barra de proceso de cuanto queda por
  descargar. Manejar los badge de estados In Library Ready Subtitles ready
  por badge seperados. Filtro del browser sea persistente, al ingresar a
  mirar una peli al pinchar back vuelve a la pagina 1. La vista Library
  tambien utilice imagenes de las pelis. Agregar btn para agregar a library,
  que sea independiente de download, desde el browser igual se puede agregar
  a la library con un btn de +  (que funcione tambien para quitar de
  library). Al quitar de library debe preguntar si se desea eliminar media
  (full =video, subtitles, seleccionar que borra ya que los subtitulos si
  fueron creados desde IA o transcribidos son utiles mantener. Para que sirve
  el download again? para bajar una nueva version?. por si su momento se
  descargo en 720p y ahora esta disponible en 1080p?. quitar btn browser al
  estar en /movie/{id} porque ya esta el btn en el menu arriba es redundate y
  asi quitamos espacio. Agregar /movie/{id} nombre original de la peli abajo
  del nombre actual. Título original: {name original} como lo hace IMDB.
  Agregar duracion de la peli en dato en /movie/{id}. quitar el korean
  thriller en filtros de browser, entiendo que es como un shortcut pero
  mejor quitar. agregar rango de years en el filtro. Agregar reparto
  principal en /movies/{id}. La sinopsis que este mostrando por default una
  parte con .... y que este en botoncito de mostrar mas y alli muestra todo.
  agregar filtro por actores/actrices. agregar filtro por
  director/directora. en vista /watch/{id} agregar btn back que retorne al
  movie/{id} de esa peli en watch, quitar el btn library en /watch/{id}
  porque esta arriba en el menu. TMDB puede almacenar en mi cta si la
  pelicula la vi? ejemplo agregar un check de VISTO  y muestra un badge con
  un icono de ojo indicando que la vi, pero esa info puede quedar en TMDB o
  queda a nivel de cinema?. hace ODD y nueva rama"
- **L2** — Exploration findings: "Download again" calls the same
  `POST /api/library/request` as Download; for `ready`/`downloading`/
  `importing` it is a server no-op (`backend/src/routes/library.ts:206-221`),
  so on a playable movie it does nothing. Download progress (0..1) exists only
  as a `/ws` event (`backend/src/downloads.ts:659-666`), not stored nor REST.
  Requesting = adding to library = starting a download (one endpoint). Removal
  deletes the whole movie folder (`backend/src/removal.ts:52-95`). Subtitle
  provenance is stored (`subtitles.source`, `auto_generated`). TMDB auth is a
  v3 `api_key` only; no account/session calls exist. Browse page is component
  state, not URL, hence the reset.
- **L3** — T1 design artifact for validation: `design/cinema-themes/`
  (`01-library-biomech`, `02-library-videoclub`, `03-browse`, `04-detail`,
  `05-remove-dialog`, `06-settings-appearance`, `07-player`), each with an
  artboard-only theme switch (Classic / Biomech / Videoclub). Design system
  synced read-only into `design/system.md` + `design/system.html`.
- **L4** — User decisions on L3 (verbatim feedback): "el desing es tal
  cual? siento que el fondo de biomecanic o video club estan feos como
  basicos. en general la distribucion de bts y como esta organizado esta bn
  es la idea. pero entre clasic o bio solo cambia el fondo los bts son
  iguales." → layout approved; themes must also restyle components
  (buttons, cards, inputs, badges), and backgrounds need real artwork, not
  flat CSS. S8: "Buscar mejor versión" (replace Download again with a
  better-quality search that swaps the video and keeps subtitles). S19:
  "Sólo en Cinema" (watched stored locally, no TMDB account). S7: kept
  subtitles → "Sale de la library" (movie leaves Library; kept subtitles stay
  on disk and are reused if re-added).
- **L5** — Round 2 of the artifact: per-theme component styles (Biomech:
  gunmetal capsule buttons, chamfered bezel cards, recessed inputs, hex
  toggle, teal progress; Videoclub: hard-shadow print buttons, VHS-case cards
  with cream label, sticker badges, yellow toggle) and SVG backgrounds
  (generator kept in `design/cinema-themes/_src/`). User answer: "Fondos con
  arte real" — the user will supply clean background images (no UI); until
  then the SVG backgrounds are the fallback. Layout and components accepted.
- **L6** — T2 execution (S4, S12, S13, S16, S17), no commit yet. The `/browse`
  query string is the only state: `genreId`, `originCountry`, `yearFrom`,
  `yearTo`, `cast`, `director`, `q`, `page`. A person travels as
  `<tmdbId>:<name>` (`cast=17279:Song%20Kang-ho`), the name URL-encoded so the
  id alone is enough to filter and a person with no known name still works;
  `browseHref` writes `page` only when it is > 1, and `parseRoute` drops
  unknown/invalid values (non-4-digit years, an inverted range, a person
  value without a positive id, page < 1). The component-state page and its
  reset effect are gone: the page comes from the URL, a filter change
  navigates with `page: 1`, a page change keeps the filters (the reset bug of
  S4). S12: the "Korean thrillers" button and its preset are removed; the
  genre+country combination is still reachable by hand. S13: backend
  `GET /api/catalog/movies` takes `yearFrom`/`yearTo` (4-digit ints, empty =
  absent, `yearFrom > yearTo` → 400 `invalid_request` with no TMDB call) and
  sends `primary_release_date.gte=YYYY-01-01` / `.lte=YYYY-12-31`. S16/S17:
  `castId` → `with_cast`, `directorId` → `with_crew` (positive ints), and the
  new `GET /api/catalog/people?q=` (same `requireAuth` preHandler and TMDB
  error mapping) → `/search/person`, mapped to
  `{ results: [{ id, name, knownForDepartment, profilePath }] }`; the web
  typeahead is `web/src/components/PersonPicker.tsx`. Active filters render as
  removable chips with *Clear all*; *Reset* navigates to bare `/browse`.
  Docs: README Browse features and the ARCHITECTURE Browse bullet (params and
  both endpoints). Note: `docs/INSTALL.md` still says "Browse → Korean →
  Thriller" in its acceptance checklist — outside this task's edit surface and
  still reachable by typing `KR` + picking Thriller, so it was left for a
  follow-up.
- **L7** — T3 + T4 execution (S9, S10, S11, S14, S15, S18), no commit yet.
  Backend: `Tmdb.movieDetails` now calls `/movie/{id}` with
  `append_to_response=credits` (one request) and maps `TmdbMovieDetails` =
  the list row **plus** `originalTitle`, `runtime` (`null` when TMDB sends
  `null`/`0` — a zero-minute film does not exist), `cast`
  (`{id,name,character,profilePath,order}`, sorted by `order`, capped at
  `MAIN_CAST_LIMIT = 10`, rows without id/name dropped) and `directors`
  (`{id,name}` of crew rows whose `job === 'Director'`, deduped by id). Every
  list field and every existing detail field is unchanged, so `/api/library/*`
  (which also calls `movieDetails`) keeps working. Web: pure rules live in
  `web/src/lib/movie-details.ts` (`formatRuntime` → `2 h 12 min` / `58 min` /
  `2 h`, `originalTitleLine` → `Título original: …` only when the titles
  differ ignoring case and padding, `topCast`, `castInitials`,
  `movieCastHref`/`movieDirectorHref`, `synopsisOverflows`) and
  `playerBackHref` in `web/src/lib/library.ts` (`/movie/{tmdbId}`, `/library`
  when the item is gone). S9: the "‹ Browse" button and the redundant
  history-`Back` button of the action row are gone (top menu covers both; the
  approved `04-detail.html` has neither). S15: `Synopsis` clamps to 3 lines
  via `-webkit-line-clamp` and shows the toggle only when `scrollHeight`
  really exceeds the clamped box, so a short synopsis has no button at all.
  S14: `MainCast` renders the top 10 as buttons (remote-friendly, the app
  never reloads) → `/browse?cast=<id>:<name>`; directors render as inline
  `linkbtn`s under the synopsis facts → `/browse?director=<id>:<name>`;
  profile photos via `profileUrl` (`w185`) with initials as the fallback.
  S18: the player reads `api.libraryItems()` once per item and navigates to
  `/movie/{tmdbId}`; the Library button is gone (the top menu has it).
  Tests: backend `catalog.test.ts` "movie details (T3)" (single call with
  `append_to_response=credits`, billing order + cap, crew-job director
  extraction with dedupe, malformed-row drops, missing runtime/credits) and
  the extended exact-payload assertion; web `test/movie-details.test.ts` +
  `test/library.test.ts` (`playerBackHref`). Docs: README *Detail*/*Watch*
  features and the ARCHITECTURE Detail/Player bullets (new payload fields and
  the credits endpoint).
- **L8** — T5 + T6 execution (S5, S3, S2), no commit yet. Backend: migration
  10 `item_poster_path` (`ALTER TABLE items ADD COLUMN poster_path TEXT`),
  `LibraryItem.posterPath`, populated on `POST /api/library/request` from the
  `movieDetails` call the route already makes (also on a re-request), and
  `progress: { fraction, downloadedBytes, totalBytes, etaSeconds } | null` in
  `GET /api/library/items`, non-null only while `mediaState === 'downloading'`.
  **Poster backfill choice**: lazy, on the list — an item with a NULL
  `posterPath` is filled from `tmdb.movieDetails` inside the list handler,
  best effort (`catch` → the card keeps its placeholder, the list never
  fails) and persisted, so it is a one-off per row. Reason: no second job, no
  migration that calls TMDB, and the TMDB client already caches.
  **Progress storage choice**: in memory in the download orchestrator
  (`Downloads.progressFor(itemId)`, a `Map<number, ItemProgress>`), because it
  is ephemeral polling data (a restart re-polls qBittorrent within seconds),
  no screen reads it after the download ends, and a DB write per 5 s poll tick
  per item buys nothing. `qBittorrent /torrents/info` now also maps
  `completed`, `amount_left` and `eta` (8640000 = infinite → `etaSeconds:
  null`); the snapshot is written on every poll and cleared on completion,
  stall, terminal failure and a new attempt. Web: `mediaBadge`/`subtitleBadge`
  in `web/src/lib/library.ts` (label + icon + tone; the label maps stay the
  single source), `formatSize`/`progressPercent`/`progressLabel`/`etaLabel`
  (`62% · 1.4 of 2.3 GB`, `~6 min left`), the new
  `web/src/components/DownloadProgress.tsx` (`role="progressbar"` +
  `aria-valuenow`), `LibraryCard` restructured per the approved
  `01-library-biomech.html` layout (poster on top, title/year, two pills,
  progress, actions) with classic styles only, and the same bar in Detail's
  library area; both screens now also refetch on the pushed
  `item.progress` event (the 5 s poll remains the fallback). Tests: backend `library.test.ts` (poster stored + listed +
  lazy backfill + backfill failure, progress over REST, null when not
  downloading, migration list 1..10), `downloads.test.ts` (snapshot values,
  derived bytes, infinite eta, cleared on completion/stall), `torrent.test.ts`
  (new mapped fields), `events.test.ts`/`subtitles-api.test.ts` (version
  list); web `test/library.test.ts` (badge selection per state, progress text
  and eta). Docs: ARCHITECTURE Library bullet + torrent-progress line, README
  *Library* features.
- **L9** — User supplied clean backgrounds `docs/bk-biomecanic.png` and
  `docs/bk-video-club.png` (1672×941) and said: "PD: no comitees los png en
  docs vale?". Asked about the recognizable movie posters in the first
  videoclub image; the user answered "cambie la imagen de fondo de
  video-club" (new image has generic VHS art, no brands). Decision for T10:
  ship optimized copies (WebP/JPEG) under `web/public/themes/`; the PNGs in
  `docs/` stay uncommitted.
- **L10** — T7 execution (S6, S7 + the S3 "In library" pill), no commit yet.
  **Membership (S6)**: `POST /api/library/items {tmdbId}` adds a movie
  without searching or downloading it — `movieDetails` fills title, year,
  IMDb id, original language and poster, the new media state
  `not-downloaded` says what it is and subtitle state is `none` (there is no
  video to subtitle). Adding an existing movie is a no-op (no TMDB call, same
  item); `POST /api/library/request` is unchanged and is what the card's
  *Download* action calls, so the download path is not duplicated. **Remove
  (S7)**: `DELETE /api/library/:itemId` takes an optional
  `{deleteVideo, deleteDownloadedSubtitles, deleteAiSubtitles}` body; absent
  options (and "everything selected"/"nothing left to keep") still run the
  T15 full delete, so existing clients and tests keep their behaviour and
  keep answering `204`. Any other choice deletes the selected files one by
  one (every path through `resolveLibraryPath`, confined to the item's own
  `media/movies/<folder>`, validated before the first mutation) and archives
  the item. **Archive representation**: `items.archived_at` (migration 11) —
  the row stays, `library.list()` skips it (`{includeArchived:true}` for the
  retention sweep, which still owns a kept video's torrent), the job claim
  never picks it. Kept tracks carry `subtitles.kept = 1`, which (a) excludes
  their language from the next claim ("no re-generation"), (b) lets the claim
  mark the item `ready` at once when the kept tracks cover every target
  language, and (c) makes `reconcileTracks` prune skip them, because their
  file is on disk on purpose. The torrent is stopped only when the video is
  deleted; a kept video keeps its `ready` state and only leaves the listing.
  Re-adding (add or request) clears `archived_at` on the same row.
  `GET /api/library/:itemId/removal` feeds the dialog:
  `{ preview: { video: {sizeBytes} | null, tracks: [{id, language, source,
  autoGenerated, kind, sizeBytes}] } }`, `kind = downloaded` for
  sidecar/opensubtitles/subdl, `ai` for translated/generated/autoGenerated;
  no absolute path is sent. **Web**: `web/src/lib/removal.ts` holds the pure
  dialog rules (defaults: video + downloaded checked, AI unchecked, empty
  groups unchecked; option rows with languages/sources/size; live summary;
  action label), `libraryToggle()` in `web/src/lib/library.ts` gives
  `aria-pressed` + the exact accessible names "Add/Remove <title> to/from
  library", `LibraryToggle` and `RemoveDialog` are the components (classic
  styles only, per `03-browse.html` / `05-remove-dialog.html`), `MovieCard`
  is now a div with an inner card button plus the corner toggle (nested
  buttons are invalid), Browse and Detail both add/remove through it, and the
  Library card offers *Download* for `not-downloaded` items and opens the
  dialog on *Remove* (the old two-step confirm is gone). Tests: backend
  `removal.test.ts` (preview, the option matrix, full-removal fallbacks, path
  escapes, torrent failure), `library.test.ts` (add/idempotency/no upstream
  call, request unchanged, delete matrix over HTTP, archived item excluded
  from the listing, revival through both add and request, claim skips
  archived, kept language not regenerated, kept track survives a prune); web
  `test/removal.test.ts` + `test/library.test.ts` (toggle labels, state
  label, badge, `needsDownload`). Docs: README *Browse*/*Detail*/*Library* and
  the ARCHITECTURE Browse/Detail/Library/Storage bullets, the state machine
  and both endpoints.
- **L11** — Independent verify of T7 (risk item 1): S6, S7 and data safety
  MET; no blocker. Advisory fixed: archiving an item with no video on disk
  (an in-flight download) now stops its torrent and resets the media fields,
  since archived items are never polled (`backend/src/removal.ts`, test
  "stops an in-flight download when archiving an item that has no video
  yet").
- **L12** — Native review of the T7 range (`10a460d..1fc25db`, escalated item
  1) approved (lineage `review-5a86d76550d52ea3`). Advisory findings (non
  blocking, follow-up): R3-missing-subtitle-removal (a selected subtitle whose
  file vanished fails the partial removal with invalid_path),
  R3-stale-subtitle-state (deleting every track while keeping the video leaves
  subtitleState ready), R4-partial-removal-recovery (partial removal not
  failure-atomic), R4-stale-kept-track (a kept track whose file vanished is
  never pruned).
- **L13** — T8 (S8) + T9 (S19) + the two T7 review follow-ups, no commit yet.
  **S8 "Look for a better version"** replaces "Download again" on Detail (the
  old button called the request route, a server no-op on `ready` — L53 is
  untouched). `POST /api/library/:itemId/upgrade` searches the indexer, keeps
  only releases **strictly better** than the one on disk and starts the best
  of them; no better release answers `200 {upgraded:false,
  reason:'no_better_release'}` and changes nothing (`upgrade_in_progress`
  while one runs, `409 not_ready` for a non-playable item, `404` unknown,
  `507` under the free-space guard). **"Better" is defined** in
  `quality.ts`/`isBetterRelease` as a lexicographic comparison: resolution
  (`480p < 720p < 1080p < 2160p`; unknown, including an item whose current
  release is unknown, below all) then the profile's own source order (Auto:
  WEB-DL > BluRay; Max: BluRay > WEB-DL; **Minimal has no source order**, it
  is a size policy, so it can only upgrade the resolution) then codec for
  Auto/Manual (H.264 first; HEVC/AV1 next with a hardware transcoder, above
  HEVC without one). Size/seeders/swarm only decide *which* better candidate
  is taken (`pickRelease`), and the torrent the item already plays is never a
  candidate. **State**: the upgrade cannot live in the media fields — the
  item must stay `ready` (playable, and re-request must stay a no-op) — so
  migration 12 adds `upgrade_state` (`searching → downloading → importing`),
  `upgrade_title/info_hash/magnet_url/quality/download_path`; `downloads.ts`
  is now one attempt/stall/safety engine with two runs (`media` and
  `upgrade`, separate sessions and in-memory progress snapshots map), and
  upgrade fallbacks are filtered by `isBetterRelease` too. `GET
  /api/library/items` sends `upgrade: {state, quality, progress} | null`
  (progress only while downloading) and Detail/Library show *Upgrading to
  1080p…* with the T6 bar. **Swap (data safety, risk item 1)**: the upgrade
  import (`imports.ts#importUpgrade`) validates the current video with
  `resolveLibraryPath` + inside a real `media/movies/<folder>` **before** any
  mutation, links the new video into the **same** folder (same name → link to
  a staging name and `rename` over the old file, so the playable path is never
  missing; other extension → link, then delete the old file), moves the
  upgrade fields into the item (`selected*`, `downloadPath`, `filePath`),
  sets `subtitleState: 'pending'` so the existing pipeline re-validates sync
  against the new timing (tracks are never touched; a new `.srt` path is not
  invented), and finally deletes the **old torrent**. Any failure (no video,
  link error, invalid path) clears the upgrade fields, drops the *useless new*
  torrent and leaves the old file, its torrent and the item exactly as they
  were — an upgrade can never make a playable movie worse. The item DTO no
  longer carries `selectedMagnetUrl`/`upgradeMagnetUrl` (a Prowlarr proxy url
  with the api key), and a test pins that. **S19 watched**: migration 13 adds
  `watched(tmdb_id PRIMARY KEY, watched_at)` — keyed by the TMDB movie
  (decision L4 "Sólo en Cinema"), so Browse can mark a movie that is not in
  the library and the mark survives the item leaving it; no TMDB account call.
  `GET /api/library/watched` → `{tmdbIds}`, `POST /api/library/watched
  {tmdbId}` (idempotent, keeps the first timestamp), `DELETE
  /api/library/watched/:tmdbId` → `204` (also when unmarked). Web: the pure
  rules are `web/src/lib/watched.ts` (`watchedSet`, `isWatched`,
  `watchedToggle` — pressed/label/aria-label) and `upgradeLabel` +
  `upgradeResolution` in `web/src/lib/library.ts`; the `WatchedPill` renders
  the eye + "Watched" over a poster on Browse, Library and Detail, and
  `WatchedToggle` is the Detail button (`aria-pressed`). The optional
  Library watched tile/filter was not added (the spec marks it optional; the
  eye pill covers the "did I see this" question in all three grids). **T7 follow-ups**:
  R3-missing-subtitle-removal — a selected track whose file vanished counts as
  already deleted (its row is dropped, no file touched) while a lexical or
  realpath escape is still `400 invalid_path`; the folder anchor now exists in
  both its lexical and realpath form (`realpath` of the media root), so a
  symlinked/mounted `LIBRARY_DIR` (where a missing file cannot be realpath'd)
  no longer looks like an escape. A removal also drops a better-version run
  that is still in flight (its torrent removed): an archived item is never
  polled, so it could never be imported. R3-stale-subtitle-state — deleting every
  track while keeping the video sets `subtitleState: 'none'` instead of
  leaving `ready`. R4-partial-removal-recovery and R4-stale-kept-track remain
  open (not requested here). Tests: backend `upgrade.test.ts` (order/isBetter/
  pickUpgrade), `downloads.test.ts` ("startUpgrade"/"pollUpgrades": the item
  stays ready and playable, progress snapshot, better-only fallback, failure
  clears the run), `imports.test.ts` ("importUpgrade": in-place swap, other
  extension, keeps tracks + pending subtitles, old torrent after the swap,
  failure keeps the old file, path escapes), `library.test.ts` (upgrade route
  matrix, DTO, no magnet in the payload, watched mark/list/unmark/idempotency/
  survives removal/no-session), `removal.test.ts` (the two R3 cases incl. a
  symlinked root and the missing-file escape), migration list 1..13; web
  `test/watched.test.ts`, `upgradeLabel` in `test/library.test.ts`, the
  upgrade/watched endpoints in `test/api.test.ts`. Docs: ARCHITECTURE
  (Detail/Library/Browse bullets, the "better version" definition, the state
  machine, the import swap, the watched store) and README (Browse/Detail/
  Library features + a *Watched* section).
- **L14** — T8 (S8) follow-ups from the independent verify of `8561692`, no
  commit yet. **F1 (medium, stale `searching`)**: the route stored
  `upgrade_state='searching'` and only then started the download, so a restart
  in that window (the metadata wait lasts up to 180 s) left a state nothing
  polls and the route could only answer `upgrade_in_progress` forever.
  Chosen fix: `pollUpgrades()` first runs `recoverStaleUpgrades()` — a
  `searching` item **without a live in-process session** is a leftover, so its
  half-added upgrade torrent is dropped with its files (`deleteFiles: true`,
  never the hash the item plays) and the run is cleared, which leaves the
  playable file, its torrent and the item exactly as they were and makes the
  button work again. Resuming was rejected: it would have to reconcile
  whatever the dead process left in qBittorrent, and the first resume attempt
  of an already-added torrent only answers 409. A start still in flight is
  never touched (the session is registered synchronously, before the first
  `await`), and the route's `searching`→`startUpgrade` sequence has no `await`
  in between, so a poll tick cannot slip into that window. **F2 (low,
  symlinked `LIBRARY_DIR`)**: the swap compared the lexical `mediaRoot` with a
  realpath'd folder, so a mount/junction root answered `invalid_path`. The
  guard now lives in the new `backend/src/media-folder.ts`
  (`createMovieFolderGuard` → lexical + real root, `folderOf()` returning both
  forms) and is used by both `imports.ts` and `removal.ts` instead of being
  duplicated; the swap does its file work in the real folder but writes
  `filePath` back with the spelling the item already had, so a *second*
  upgrade passes the same guard instead of failing on a real path outside the
  lexical root. **F3 (low, path leak)**: `upgradeDownloadPath` is stripped from
  the item DTO next to the magnet urls (`filePath`/`downloadPath` untouched).
  Tests: `downloads.test.ts` (stale `searching` recovered + torrent dropped,
  and an in-flight start left alone), `imports.test.ts` (swap through a
  junctioned root, storing the configured spelling), `library.test.ts` (no
  `upgradeDownloadPath` and no `torrents/` path in the list payload). Docs:
  the ARCHITECTURE "A better version" section records the recovery, the shared
  folder guard and the DTO rule.
- **L15** — T8 native-review corrections: R4-concurrent-upgrade-claim (the upgrade route claims the item in-process before its first `await`, released in a `finally`, so two requests can no longer start competing upgrades) and R4-upgrade-swap-db-failure (`importUpgrade` stores the new `filePath` before deleting the old file, drops the new one and gives the upgrade up when that update throws, and only reports a failing removal of the old file).
- **L16** — Native review of `1fc25db..59ccaf5` (T8/T9, escalated item 1)
  approved after one correction (lineage `review-e41a98bbc22c2ea0`). Advisory
  follow-ups fixed: info hashes compare case-insensitively (`sameInfoHash`) in
  upgrade selection and stale-upgrade recovery, so the playing torrent can
  never be mistaken for the upgrade; archived items answer 404 on upgrade.
  Still open (advisory, from L12): R4-partial-removal-recovery,
  R4-stale-kept-track.
- **L17** — T10 execution (S1), no commit yet. **Backend**: `ui_theme` in the
  existing settings store (`UI_THEME_KEY`, `UI_THEMES = classic | biomech |
  videoclub`, `DEFAULT_UI_THEME = 'classic'`, `isUiTheme`) and in
  `GET/PUT /api/settings` (`uiTheme`, a `z.enum` in the PUT body, so an
  unknown value is `400 invalid_request` and writes nothing; an unknown
  *stored* value reads back as `classic`). It is server-wide and has no env
  var: `env.example`, compose and `docs/INSTALL.md` are untouched on purpose.
  **Web registry**: `web/src/lib/themes.ts` is the single list (`THEMES`,
  `DEFAULT_THEME`) plus the pure helpers `isThemeId`, `resolveTheme(value)`
  (unknown/missing → default), `themeById`, `applyTheme(root, theme)` (always
  writes a valid `data-theme`), `readThemeCache`/`writeThemeCache` (tolerate a
  throwing/absent `localStorage`), `themeStorage()` and `activateTheme`
  (apply + mirror). `data-theme` lives on `<html>`, with a static
  `data-theme="classic"` in `index.html` so the first paint is defined.
  **No flash**: `main.tsx` applies the cached theme before React renders (so
  the login screen shows it) and `App` reconciles with `GET /api/settings`
  once there is a session; Settings also reconciles on load. **Picker**:
  `web/src/components/ThemeCards.tsx` is a real `<fieldset>` with a legend of
  native radios inside `<label>` cards (arrow keys and Space work, focus ring
  on `:focus-within`, the selected state on `.tcard--selected` instead of
  `:has()`, which keeps older TV browsers working); each card previews its
  theme's own artwork. Picking applies + caches at once, then
  `PUT /api/settings`, and a failed save reverts to the last saved theme.
  **CSS**: `styles.css` stays the classic baseline; `web/src/themes.css`
  (imported once, after it) holds the classic token defaults the themed
  components read plus the `[data-theme='biomech']` / `[data-theme='videoclub']`
  token blocks and component rules (topbar/nav/brand, buttons, cards,
  libcards, badges, hints, inputs/keypad/dropdown/login, filter panel, chips,
  library toggle, watched sticker, progress + storage bars,
  dialog/scrim/removal options, settings panels, activity log, cast avatars,
  titles, pager) ported from the approved artboards and converted from their
  16px root to the production 20px root (`px / 16` → rem). Classic therefore
  renders exactly as before: no rule targets `classic`, it only inherits the
  new tokens' default values.
  **Backgrounds**: the user's art moved from `web/public/themes/` to
  `web/src/assets/themes/{biomech,videoclub}.jpg` and is imported from
  `themes.css`, so Vite emits `dist/assets/<name>-<hash>.jpg` and the backend
  serves it `immutable` (the `assets/` branch of `backend/src/web.ts`); this
  avoids `/themes/*.jpg` under the SPA fallback and needs no backend change.
  It is a fixed `body::before` layer (never `background-attachment: fixed`)
  with `background-size: cover` and a per-theme dark scrim, so text keeps AA
  contrast and panels stay opaque. Motion is limited to a border transition
  under `prefers-reduced-motion: no-preference` (the optional neon flicker was
  left out). No `.tile` rules: production has no status tiles (those are only
  on the artboard Dashboard).
  **Tests**: backend `settings-api.test.ts` (default `classic` over HTTP, the
  `ui_theme` row after PUT, other settings untouched when only the theme
  changes, unknown/non-string theme → `400` with the stored value unchanged,
  unknown stored value reads back as `classic`); web `test/themes.test.ts`
  (registry order/uniqueness/labels, lookup + fallback, `resolveTheme` on
  every junk value, cache round-trip/missing/invalid/throwing storage,
  `applyTheme` never clearing the attribute, `activateTheme`, `themeStorage`
  with no browser or a blocked one). **Docs**: README *Themes* section (and
  the Settings feature line) with how to add one; ARCHITECTURE *Themes*
  subsection, the Settings bullet and the backend *Settings store* bullet.
  Note: `design/cinema-themes/_src/gen.py` still generates the SVG fallback
  backgrounds; the app no longer uses them but they stay as artifact source.
- **L18** — Close: full suites green on `61de6f2` (backend 555 passed / 2
  skipped, web 304 passed, typechecks + build OK, worker 649 OK). Visual check
  of the login screen per theme via Vite dev + Edge headless. Not verified:
  authenticated screens per theme against a live backend, and the TV.
- **L19** — Deployed locally on user request ("hiciste el build? para ver la
  nueva version funcionando"): DB backup in `data/backups/`, then
  `docker compose up -d --build backend`. Backend healthy, schema 9 → 13, 11
  items intact; `/` is `no-store`, theme images under `/assets/` are
  `immutable` `image/jpeg`.
- **L20** — User feedback after deploy (verbatim): "1- en browser no debe estar
  el badge abajo de `in library` porque ya esta el check de agregar o quitar
  de library asi esta demas el badges abajo. 2- en /movie/{id} falta el btn
  back, si estoy en browser entro a una peli ya no tengo back para regresar y
  volver al browser con los filtros o pagina. 3- en redundante en /movie/{id}
  en badge de `In library — Ready · Subtitles ready` [...] creo haber indicado
  la separacion de esto. 4- [...] si le doy download sale otro badge `add to
  the library - search....` y luego open library este btn igual esta demas."
  Fixed: Browse cards drop the "In library" pill; Detail gets "‹ Back"
  (history back when the previous entry is in-app, else `/browse`; `navigate`
  now stamps an in-app depth on history entries); Detail shows separate
  media/subtitle pills (shared `StatePill`) with the error explanation as its
  own line; the "Added to the library … / Open Library" block is gone.
- **L21** — User feedback: "los badges estan muy pegados a los btns de accion,
  y encuentro que son muy grandes los bts y el btn back que quede junto con
  los bts de accion despues de download o search subtitules again seria la
  ultima opcion el back". Detail actions: margin above, regular button size
  (not the TV-hero `btn--xl`), wrap, and "‹ Back" moved to the end of the row.
- **L22** — User feedback: "los cards dependiendo del nombre se ven unos mas
  grandes que otros visualmente se ve mal". Card titles always reserve two
  lines and cards fill their row/grid cell, so every card in a row has the same
  height (checked with Edge headless on Biomech and Videoclub rows and grid).
- **L23** — User feedback on Library: "los cards de pelis son muy grandes" →
  previewed half size, then "talvez en vez de 100% un 50%" → cards ≥ 10rem
  (≈7 per row at 1872 px), approved: "ya queda mucho mejor asi". Then:
  "quitar `1080p WEBRip H.264` `auto` `Play unlocks when the media is ready`
  ya que toda esta info esta en el detalle, talvez en el detalle no esta la
  calidad de la peli [...] tambien quita del library en los cards el btn de
  remove". Done: library cards drop quality/profile, the "Play unlocks" hint
  and Remove (removal stays on the Detail `In library` toggle); Detail gains a
  `Quality` fact when the item has a selected release.
- **L24** — User asked about a "disable mouse" toggle so the TV remote keys
  drive the UI. Evidence (`tools/tv-probe/results.jsonl`): the TV
  (192.168.1.123) sent 0 key events (pointer/click/wheel only); all keydowns
  came from the PC (192.168.1.91), so a page-level toggle cannot work in the
  Samsung browser. Proposed path: keyboard spatial navigation in the web app
  + a Tizen web-app wrapper (receives arrows/OK/Back). User decision: "Dejarlo
  para después".
