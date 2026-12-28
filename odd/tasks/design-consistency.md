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

## Tasks

| ID | Specs | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1 | Library card hover parity with Dashboard/Browse | done | f02d55d |
| T2 | S2 | Dashboard carousel must not clip the hover lift/glow | done | f02d55d |
| T3 | S3 | Library shelf nav buttons: same hide-at-edge logic as Dashboard, theme-appropriate arrows | done | f02d55d |
| T4 | S4 | Design proposal artboard for detail statuses, release buttons and dropdowns (all themes) | done | f4564c4 |
| T5 | S5 | Remove Biomech theme; retheme default to blue/cyan/purple and restyle badges | done | f02d55d, f4564c4 |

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
