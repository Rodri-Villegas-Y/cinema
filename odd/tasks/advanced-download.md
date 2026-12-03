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
| T1 | S1 | Release picker for a new download: backend lists candidate releases (resolution, source, codec, size, seeders, language tags from the name) and starts the download with the chosen one; Detail "Advanced download" UI | in progress | — |
| T2 | S1 | The same picker on a movie that already has a file: choose any release (also a lower resolution) to replace the current one, reusing the T8 safe swap; no "strictly better" restriction when the user chooses | pending | — |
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
