# Player controls

Smaller player controls, readable audio/subtitle panels and an audio switch that
plays the chosen track. Branch: `feat/player-controls`.

## Specs

- **S1 — Smaller controls.** "al mostrar los controles es muy grande la barra y los
  bts del mismo". The bar, its buttons, the centre Play and the title shrink.
- **S2 — Audio panel.** "las opciones de audio se ven muy grandes y se solapan".
  Mockup: a panel over the seek bar with icon, "Audio", a close button and a row of
  cards (name, detail under it), previous/next arrows when they do not fit; the
  selected card is light with a gold border and a check. Reduced sizes.
- **S3 — Correct audio.** "no me esta tomando el audio selecciono japones y no
  cambia o no logra seleccionar el correcto tambien". The track played is the track
  chosen.
- **S4 — Subtitles panel.** Mockup: same panel, right aligned: "Off" and the tracks
  in a single row, and on their right the sync controls in this order: `-0.5` `+0.5`
  `value` `reset` (L7). Reduced sizes. A phone puts the sync controls underneath.
- UI text stays in English, like the rest of the app; phones keep the bottom sheet.

## Tasks

- [x] T1 (S3) Backend: negotiate the chosen audio track — inline, 6957f9c
- [x] T2 (S1, S2, S4) Web: compact controls and the two panels — gentle-ai-worker, 90f85e6
- [x] T3 (S3) Web: remember the track by identity, not only by index — inline, e79709b
- [x] T4 (S4) Web: subtitles panel in one row, new sync order — inline, 7460907
- [x] T5 (S3) Web: find the chosen track after its index is refused or moves — inline, eb13d56

### T2 design

1rem = 20 px on TV/PC. Outside the phone blocks:

- Icons 1.5rem; buttons 2.6rem (Play 2.8rem); button labels 0.6rem; time 0.85rem;
  volume slider 5.5rem wide; track and slider hit area 1.5rem tall; controls padding
  about 0.9rem 0.9rem 0.4rem; centre Play 4rem with a 2rem icon; title 1.05rem.
  The phone sizes stay as they are.
- One shared panel component (icon, title, round close button, body). It is
  positioned against `.player__controls` (the slots stop being the containing block),
  just above the seek bar, never wider than the controls and never taller than the
  stage leaves. Audio: up to the full width, centred. Subtitles: right aligned,
  about 20rem. While open its button shows in gold (`aria-expanded`).
- Selected choice: cream background, dark text, gold border and a check. Others: dark
  grey with a thin border. Choice titles 0.85rem, details 0.68rem, panel title
  0.95rem. Text never overlaps: a long name is cut with an ellipsis and complete in
  `title`.
- Audio cards: one horizontal row, about 9–12rem each, never shrunk below their
  text; round previous/next arrows only when the row overflows, disabled at the
  ends; the selected card is scrolled into view when the panel opens.
- Card text comes from a pure helper in `web/src/lib/audio-tracks.ts`. From Jellyfin's
  label it drops the trailing codec/layout/default parts and moves a parenthesis to
  the detail, repeating nothing. For Street Fighter II (all `aac`, 2 channels):

  | label (language) | title | detail |
  | --- | --- | --- |
  | English 5.1 (US unrated) - AAC - Por defecto (eng, default) | English 5.1 | US unrated · AAC |
  | English Stereo (UK unrated) - AAC (eng) | English Stereo | UK unrated · AAC |
  | English (with Japanese score) - AAC - Stereo (eng) | English | with Japanese score · AAC Stereo |
  | Japanese (Stereo) - AAC (jpn) | Japanese | AAC Stereo |
  | Isolated Japanese Score - AAC - Stereo (jpn) | Isolated Japanese Score | AAC Stereo |

  The language name is added to the detail when the title does not contain it.
- Phones: the bottom sheet stays, with the same header; audio choices stack in a
  column without arrows and without shrinking.

## Log

- **L1 (user).** "mejoremos los controles del reproductor, nueva rama y odd, [Image
  #1] 1- al mostrar los controles es muy grande la barra y los bts del mismo 2-
  [Image #2] las opciones de audio se ven muy grandes y se solapan y no me esta
  tomando el audio selecciono japones y no cambia o no logra seleccionar el correcto
  tambien. 3- ideas [Image #3] [Image #4] pero reduciendo los tamanios"
- **L2 (live finding).** Jellyfin 12 ignores `AudioStreamIndex` in `PlaybackInfo`
  unless `MediaSourceId` comes with it. Street Fighter II (6 tracks): asking for
  10 (Japanese) or 11 answered a URL with `AudioStreamIndex=6` (English); with
  `MediaSourceId` it answered 10 and 11. The backend trusted that URL while
  reporting the requested index as selected.
- **L3.** The overlap was CSS: rows in a height-limited flex column shrank below
  their text.
- **L4 (T2 check).** Fixture `web/test/player-controls.browser.html` looked at in a
  browser: 1176×660 window (both panels, arrows, sync row) and 390×640 phone (both
  sheets). Not tried on the TV.
- **L5 (live check of T1).** Deployed; streamed audio packets compared with the file's
  by hash: asking for 10 plays "Japanese (Stereo)", 11 "Isolated Japanese Score" (137
  of 137 packets each, no match in the other tracks).
- **L6 (live finding, T3).** Jellyfin numbers a sidecar subtitle first (index 0), so its
  audio indexes move when a subtitle file is added or removed, and a remembered index
  could then start the neighbouring track.
- **L7 (user, after trying T1/T2).** "lo acabo de probar y funciona, haria un cambio con
  el CC [Image #1] es un solo fila los subtitutlos disponibles y luego a la derecha las
  opciones de adelantar oa atrasar los subs. [Image #2] y aca un cambio btns orden seria
  `-0.5` `+0.5` `value` `reset`". Reset is now always shown, disabled at 0, so the
  buttons do not move while they are being clicked.
- **L8 (independent verification of T1-T4).** All specs met but S3 in part: with a
  subtitle file *removed*, the last audio track's old index answered 400 and the choice
  was forgotten; and with the film open, a card could send a stale index. T5 makes the
  track's identity decide in both cases, keeps the choice after a temporary failure and
  the position after a failed switch, and gives the phone panel 40 px targets.
- **L9 (second verification).** T5 confirmed in a real browser with a mocked API. Fixed
  after it: corrections are limited (a server whose indexes never settle looped), and the
  phone row fits 360 px. Left as known, low: a card whose track vanished from the file
  while the film is open plays the default without a notice; picking a card again within
  the moment a failed switch is being undone, or a direct stream failing right after a
  switch, can restart the film.
- **L10 (last verification, `0b06be5`).** The real cases pass and the loop is bounded.
  Accepted, only with a server that renumbers on every request or reports another track
  than the one asked: the stored choice can be cleared, a switch can end in an error, and
  picking that track can stay on "Switching audio…". Phone control buttons are 34 px
  wide (40 px tall) so the row fits 360 px.
