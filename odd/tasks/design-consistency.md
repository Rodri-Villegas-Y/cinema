# Cinema — design consistency round (cards, carousels, detail actions, themes)

Cross-view visual consistency after the VHS/videoclub design work, plus theme
cleanup. Branch `feat/design-consistency`. Workers read this file until
`## Log`, plus `AGENTS.md` and `docs/ARCHITECTURE.md`, before starting a task.

## Specs

- **S1 — Hover parity in Library.** "en dashboard y browser el hover marca los
  bordes y levanta el card, pero en library solo marca el cuadro de la foto,
  debe quedar como la misma logica de dasboard y browser."
- **S2 — Dashboard hover not clipped.** "en el dashboard se cortan el hover el
  card, eso no pasa en browser."
- **S3 — Carousel buttons like Dashboard.** "en dashboard me gustan los bts
  del carrusel y aparte de ocultan cuando ya no hay mas disponible vs en
  library siempre se ven y esos iconos de < > no se aprecian bn usar misma
  logica que dashboard en bts incluso podrian tener un aspecto mas adoc al
  theme."
- **S4 — Detail statuses / release buttons / dropdown proposal.** "genera un
  propuesta mejor para la vista de estados, release botones y dropdown acorde
  a theme."
- **S5 — Remove Biomech, new default palette.** "eliminar theme de biomecanic
  y el default de cinama que tenga colores azules celeste morado para que no
  sea igual a netflix y mejorar los badges para ese thema."

- S6 — "revise y sigue sin gustarme el design de los btns o la destribucion [Image #1] [Image #2] [Image #3] talvez el release pueda ir junto con los estados en la misma linea con el design de los estados"
- S7 — "el [Image #4] cinema logo no tiene como icono con el otro theme, para el carrusel de listas en theme default talvez podrian ser película cinematográfica (o simplemente película, celuloide o material fílmico). para que sean distintos"
- S8 — "no comiteas para revisar" — "En la app local".

- S9 — "[Image #1] [Image #2] aca unas ideas" — "Ficha + panel de Library al seleccionar (recomendado)". "En la ficha, estados a la derecha y acciones en una fila."
- S10 — "vale esto no se entendio o no me hice enteder bn [Image #1] en library no se deberia preciar para mostrar el status abajo como div aparte si ya sale en el card, lo que me referia era usar los badges en el status en el detalle, asi ej: [Image #2] faltaria el badge de release"

- S11 — "1- [Image #1] la idea que los badge de estados no salen lineas, talvez podriamos renombrar algunos status (listame todo los estados) y tambien disminuar un poco el tamanio"
- S12 — "2- creo que la caja de status en el detalle debe ser acorde al theme"
- S13 — "3- [Image #2] la barra de progreso que baja en la seccion de dowload"
- S14 — "4- si el theme de videoclub tiene estos bts nuevos [Image #3] todo los btones deberian tener ese estilo (en los cards, filtros, en descarga avanzada los que son btns normales"
- S15 — "En la ficha y en Library" — "En las tarjetas también uso nombres cortos, con CC para identificar siempre los subtítulos." Approved display order: Download: Requested, Searching, Downloading, Importing, Ready, No release, Stalled, Rejected, Failed, Not started. Subtitles: Pending, Searching, Syncing, Translating, Generating, Ready, None, Failed. Releases unchanged.

- S16 — "1- en el dashboard en mobil no parecen los bts del carrusel y tiene sentido, que en library las listas en mobil igual no se visualisen los bts del carrusel."
- S17 — "2- deje una imagen en escritorio default.png utiliza esa de fondo para el theme default le faltaba un fondo."
- S18 — "3- realiza el commit de todos los cambios, commit separados por cosas o funcionalidedes, hacer merge a main y crear tag 2.0 y me indicas los comandos para pushear el tag"

## Tasks

| ID | Specs | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1 | Library card hover parity with Dashboard/Browse | done | f02d55d |
| T2 | S2 | Dashboard carousel must not clip the hover lift/glow | done | f02d55d |
| T3 | S3 | Library shelf nav buttons: same hide-at-edge logic as Dashboard, theme-appropriate arrows | done | f02d55d |
| T4 | S4 | Design proposal artboard for detail statuses, release buttons and dropdowns (all themes) | done | f4564c4 |
| T5 | S5 | Remove Biomech theme; retheme default to blue/cyan/purple and restyle badges | done | f02d55d, f4564c4 |
| T6 | S6, S8 | Detail status strip and action groups in both themes | done | 3ab2634, c8152fa |
| T7 | S7, S8 | Classic film logo and celluloid list shelf; preserve Videoclub | done | ed981a8 |
| T8 | S8 | Check local app and leave for review | done | ff0f302 |
| T9 | S9, S8 | Movie detail and side status panel | done | 8611634, c8152fa |
| T10 | S10, S8 | Static Library badges and themed Detail badges including Releases | done | 3913f4e, 8611634 |
| T11 | S9, S10, S8 | Local browser review | done | ff0f302 |
| T12 | S11–S13, S15, S8 | Compact badges, themed status and progress | done | 3913f4e, 8611634 |
| T13 | S14, S8 | Videoclub standard buttons | done | dc77ae5 |
| T14 | S11–S15, S8 | Local verification | done | ff0f302 |
| T15 | S16, S17 | Mobile shelf and Classic backdrop | done | ed981a8, c84b842 |
| T16 | S18 | Commit by feature, merge locally and tag | done | 3913f4e..ff0f302 + local tag 2.0 |

## Log

- **L1** — User request (verbatim): "quiero retomar el design y hacer mejoras
  y manejar inconsistencias entre vistas. son artas cosas asi q nueva rama y
  ODD
  1- [Image #1] en dashboard y browser el hover marca los bordes y levanta el
  card, [Image #2] pero en library solo marca el cuadro de la foto, debe
  quedar como la misma logica de dasboard y browser.
  2- en el dashboard se cortan el hover el card, eso no pasa en browser [Image #3]
  3- en dashboard me gustan los bts del carrusel y aparte de ocultan cuando ya
  no hay mas disponible [Image #4] vs en library [Image #5] siempre se ven y
  esos iconos de < > no se aprecian bn usar misma logica que dashboard en bts
  incluso podrian tener un aspecto mas adoc al theme
  4- [Image #6] genera un propuesta mejor para la vista de estados, release
  botones y dropdown acorde a theme
  5- eliminar theme de biomecanic y el default de cinama que tenga colores
  azules celeste morado para que no sea igual a netflix y mejorar los badges
  para ese thema"
- **L2** — Scope decision: S4 is a proposal deliverable (new artboard under
  `design/cinema-themes/`, shown on the canvas) and is not implemented in app
  code until the user approves it; S1, S2, S3 and S5 are implemented.
- **L3** — Design tokens chosen for the default theme (S5): accent `#3b6fe0`
  (hover `#5b8cff`), cyan `#22d3ee`, violet `#8b5cf6`, focus `#67e8f9`, on
  indigo surfaces (`#070a17`, `#0f1631`, `#1b2649`, line `#2b3966`). Badges
  are uppercase pills whose tone drives border, translucent fill and icon
  (ready cyan, busy violet, warn amber, error rose, muted slate).
- **L4** — App-side work landed in `f02d55d` (web 442 tests, backend 714
  passed / 2 skipped, both typechecks clean). A writer launch for T5 was
  refused by admission (trigger not satisfied in this unit), so it was done
  inline. `data/cinema.db-wal` still holds a stored `ui_theme='biomech'`; the
  runtime resolves unknown ids to the default, so no migration is needed.
- **L5** — Design side landed in `f4564c4`: `design/cinema-themes/` now has 8
  artboards for two themes (`01-library-classic.html` replaces the Biomech
  board; 04 and 07 moved to Classic) and `08-detail-actions.html` is the S4
  proposal (Statuses / Release buttons / Menus, Classic↔Videoclub preview).
  `design/system.md` + `system.html` re-synced to the new default tokens.
  Live canvas check caught the proposal's `button.ddopt` rendering with the
  browser default light background; fixed in `gen.py` and regenerated.
  S4 stays a proposal: not implemented in app code until the user approves it.
- **L6** — Independent verification (Risk: item 3) returned "T1 verified, no
  blockers"; web 442 / backend 714 passed, typechecks and build green, 8
  artboards regenerate cleanly. One change-caused advisory fixed in `0798cf4`:
  the videoclub watched pill inherited the cyan icon (≈1.25:1); it now takes
  `--badge-tone: currentColor`, and `.tcard--selected` uses the accent token
  instead of the old red. White on `--accent-hover` (3.16:1) stays as large
  text (AA large passes ≥3:1); the baseline was 3.83:1.
- L7 — "revise y sigue sin gustarme el design de los btns o la destribucion [Image #1] [Image #2] [Image #3] talvez el release pueda ir junto con los estados en la misma linea con el design de los estados, no comiteas para revisar, el [Image #4] cinema logo no tiene como icono con el otro theme, para el carrusel de listas en theme default talvez podrian ser película cinematográfica (o simplemente película, celuloide o material fílmico). para que sean distintos"
- L8 — "En la app local". This iteration supersedes proposal-only L5 for the pictured detail controls, not the release picker. No commits.
- L9 — Status badges and actions verified at desktop and phone widths; outside activation closes the sibling menu.
- L10 — Checked Classic film icon, strip selection and carousel edge, and Videoclub VHS in the browser using simulated library data.
- L11 — Local Vite preview /test/cinema-design.browser.html uses real screens over mocked data. Verified 390px, desktop and 1536×749 viewport; 465 web tests, typecheck, build and diff check passed. Working tree only.
- L12 — "[Image #1] [Image #2] aca unas ideas". Selected "Ficha + panel de Library al seleccionar (recomendado)" — "En la ficha, estados a la derecha y acciones en una fila. En Library, un botón de estado en cada tarjeta abre el panel debajo de su fila. El póster sigue abriendo la ficha." Replaces the inline badges from S6. Both themes, no commits.
- L13 — Checked the right-side panel and action strip at 1240px in both themes. Below 1200px the panel flows below the description. Phone actions use two rows.
- L14 — Checked status expansion, switching and collapse in both themes at 320/390/1240/1536px, with one, two, five and six columns. Poster navigation to /movie/10 verified. Kept CC icon unbroken on narrow cards.
- L15 — 484 web tests and 10 VHS browser checks passed, typecheck and build passed. Existing tablet top bar extends past viewport at 768px. Local mock preview, no commits. Native assessment unavailable for untracked files.
- L16 — "vale esto no se entendio o no me hice enteder bn [Image #1] en library no se deberia preciar para mostrar el status abajo como div aparte si ya sale en el card, lo que me referia era usar los badges en el status en el detalle, asi ej: [Image #2] faltaria el badge de release" Supersedes the expandable Library panel from L12; preserve the rest of the local design. No commits.
- L17 — Verified Classic and Videoclub with 8 Library cards, 16 static badges, no expansion; Detail shows three themed badges in ready and downloading states. Web suite, typecheck, build and diff check passed. Native assessment unavailable for untracked files. No commits.
- L18 — "1- [Image #1] la idea que los badge de estados no salen lineas, talvez podriamos renombrar algunos status (listame todo los estados) y tambien disminuar un poco el tamanio
2- creo que la caja de status en el detalle debe ser acorde al theme
3- [Image #2] la barra de progreso que baja en la seccion de dowload
4- si el theme de videoclub tiene estos bts nuevos [Image #3] todo los btones deberian tener ese estilo (en los cards, filtros, en descarga avanzada los que son btns normales"
- L19 — "En la ficha y en Library". Preserve local work, no commits.
- L20 — 49 focused checks passed. Checked 200 badge instances without overflow in both themes, 320/360/390/1240px, and Download-row progress. Verified red stripes restored on paper.
- L21 — 7 button regression checks passed. Browser confirmed 10px corners and shared red/plum variants on cards, filters and advanced download. Preview now has Browse and Idle modes.
- L22 — Web 508/508, types, build and diff checks passed. 200 further browser checks with Downloading/CC Translating, no badge overflow. Existing chunk warning; native assessment unavailable due to untracked files. No staging or commits.
- L23 — "esta perfecto
1- el btn de cerrar lista que sea un btn normal `x close` similar a cuando se cierra el modal de trailer
2- [Image #1] el carrusel no esta pegado al inicio y es porque el btn esta oculto y esta bn que este oculto, no importa que se sobre ponga sobre el card de la lista igual que el dashbord.
3- en theme default no hay animacion de los films, videoclub tiene animacion al default agregarle animacion que las bordes horizontales se vuelvan como si estuviera reproduciendo la cienta de cine"
- L24 — Shelf: 68px inset reduced to zero with overlay arrows. Standard trailer-style close and synchronized Classic sprockets on preview/selection. Browser return clipped 40px before centering on reveal; 10/10 VHS checks now pass, web tests, typecheck and build passed. No staging or commits.
- L25 — "super esta perfecto ya estamos para terminar
1- en el dashboard en mobil no parecen los bts del carrusel y tiene sentido, que en library las listas en mobil igual no se visualisen los bts del carrusel.
2- deje una imagen en escritorio default.png utiliza esa de fondo para el theme default le faltaba un fondo.
3- realiza el commit de todos los cambios, commit separados por cosas o funcionalidedes, hacer merge a main y crear tag 2.0 y me indicas los comandos para pushear el tag"
- L26 — 513 web tests passed, typecheck and production build passed. Checked both themes at 390, 600, 601 and 1240px: native scrolling and no mobile arrows. Verified Classic artwork against the supplied PNG.
- L27 — S18 supersedes the review-only hold in S8. Local release boundaries: 3913f4e Library badges, 8611634 movie status, 3ab2634 action menus, c8152fa responsive integration (713 changed lines including its layout and regression suite), dc77ae5 standard buttons, ed981a8 shelf/brand (428 lines), c84b842 artwork, ff0f302 isolated preview. Local merge and annotated 2.0 tag only; publication is left to the user.
