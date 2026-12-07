# Movie lists — user-defined segments of the library

Feature: let the admin group their own library into named lists (e.g.
`koreanas`, `aun no salen`): create the lists from Settings, assign a
movie to one or more lists from the movie detail, and browse the library
grouped by list on the Library screen. Workers read this file until
`## Log` before starting a task.

## Specs

- **S1 — Create lists in Settings.** "en settings que exista la opcion de
  crear listas, cual es el fin? poder segmentar mi library en grupos
  cuando tengo muchas pelis"
- **S2 — No lists, unchanged library.** "si no tengo listas se visualiza
  la library tal cual"
- **S3 — Assign from detail, one or several lists.** "en el detalle de
  peli que exista un dropdown talvez para poder dejar la peli en una
  lista o varias"
- **S4 — List cards on Library.** "si hay listas creadas en library
  muestra en este ejemplo 2 cards en cuadro donde salen las pelis alli
  sale el texto segun el theme"
- **S5 — Unlisted movies still visible.** "las pelis que no esten una
  lista se visualizan tambien despues de los cards de listas"
- **S6 — No loose section when everything is listed.** "y todas las pelis
  estan en listas no deberia verse ninguna suelta"
- **S7 — Open a list from its card.** "si pincho en un card `koreanas`
  me muestra las pelis que esten en esa lista"

Design implications (non-normative, derived from the quotes): membership
is many-to-many (S3 "una lista o varias"); "unlisted" is a view filter,
not a stored list (S5/S6); list-card text must follow the active theme
(S4); a user with zero lists sees byte-identical library behavior (S2).

## Tasks

| ID | Task | Specs | Route | Risk | Status | Commit |
|---|---|---|---|---|---|---|
| T1 | DB migration appended at the **end** of `MIGRATIONS` (`backend/src/db.ts`, next version 14): `lists` (id, unique name, created_at) + `item_lists` join (item_id → items cascade, list_id → lists cascade, unique pair, item order index if needed); update the tests that assert the version list. Movie deletion cascades memberships | S1, S3 | inline | none | done | `1c02f8b` |
| T2 | Backend API + tests (public HTTP interface, `backend/test/lists.test.ts`): list CRUD (`GET/POST /api/lists`, `PATCH /api/lists/:id` rename, `DELETE /api/lists/:id` — items survive, memberships die), membership toggle (`PUT` / `DELETE /api/lists/:id/items/:itemId`), and the library payload carries each item's list ids; tests assert every observable effect incl. stored state | S1, S3, S5, S6 | inline (defines the contract web consumes) | none | done | `626edba` |
| T3 | Web API client additions (`web/src/lib/api.ts`) + Settings section: create, rename, delete lists; empty-state hint pointing to the feature's purpose | S1 | inline | none | done | `bc16b06` |
| T4 | Detail screen dropdown: for the open movie, a dropdown that lists all lists with checked membership, toggling puts/removes the movie in one or several lists (optimistic update + error revert) | S3 | inline | none | done | `d139eab` |
| T5 | Library screen: with lists → list cards **first** (theme-aware text: the list name only, e.g. `AUN NO SALEN` — no movie counts); then the unlisted movies as today; all movies listed → no loose section; card click (`koreanas`) → the movies of that list rendered **exactly like today's library grid** (an internal filter, not a new page) with a way back; zero lists → exactly today's view (differential check: same rendered result as pre-feature for a no-lists user) | S2, S4, S5, S6, S7 | inline | none | done | `f209442` |
| T6 | Close: full suites (`backend` tests + typecheck, `web` tests + typecheck + build), README/docs touch-up where the feature is user-visible, live check on the TV flow (S1→S3→S4–S7) | S1–S7 | inline | none | pending | — |

Dependencies: T2 needs T1; T3–T5 need T2's contract. T3/T4/T5 share
`web/src/lib/api.ts`, so they are sequential (or the api-client additions
land first as one small unit) — not parallel writers over a shared file.
Deleting a list never deletes movies (S5 keeps them visible unlisted).

## Log

- **L1 (2026-12-07)** — User request, verbatim: "en una rama nueva crea
  un ODD para la siguiente funcionalidad, en settings que exista la
  opcion de crear listas, cual es el fin? poder segmentar mi library en
  grupos cuando tengo muchas pelis, si no tengo listas se visualiza la
  library tal cual pero si tengo ejemplo creo las listas `koreanas` y
  `aun no salen` y en el detalle de peli que exista un dropdown talvez
  para poder dejar la peli en una lista o varias. entonces si hay listas
  creadas en library muestra en este ejemplo 2 cards en cuadro donde
  salen las pelis alli sale el texto segun el theme, y las pelis que no
  esten una lista se visualizan tambien despues de los cards de listas,
  y todas las pelis estan en listas no deberia verse ninguna suelta
  entonces y si pincho en un card `koreanas` me muestra las pelis que
  esten en esa lista. se entiende? vamos iretando"
- **L2 (2026-12-07)** — ODD document created on branch `feat/movie-lists`
  (this commit). No implementation yet; the user wants to iterate on the
  plan before tasks start.
- **L3 (2026-12-07)** — User decisions on the open points, verbatim:
  "1- solo el nombre ej: `AUN NO SALEN`. 2- al pinchar a un card que es
  una lista, me muestra la pelis que son de esa lista la visualizacion es
  igual a como se ve ahora en library al final la lista es un tipo de
  filtro interno nomas. 3- renombrar tambien". Applied: T5 rewritten
  (card = list name only; opening a list = today's library grid filtered
  internally, same visualization); rename confirmed in T3.
- **L4 (2026-12-07)** — Implementation complete, task by task, one work-unit
  commit each: T1 `1c02f8b`, T2 `626edba`, T3 `bc16b06`, T4 `453e624`, T5
  `f209442`, T6 (docs + this closure). Slice boundary: the feature landed as
  six small reviewable commits (~1.4 k authored lines total) instead of one
  ~400-line slice; delivery shape (push/PR) is the user's decision.
  Verification: backend 662 tests + typecheck green, web 361 tests +
  typecheck + build green. The live TV flow (S1→S3→S4–S7) is still pending
  the user's hands-on check — S7's way back and the theme-styled card are
  best confirmed on the television. Note: the pre-existing uncommitted
  "M" files on `main` were pure CRLF/LF noise (no content changes); the
  files this feature touched were normalized to LF before committing.
- **L5 (2026-12-07)** — User review on the deployed build (4 fixes, with
  screenshots the tool could not ingest; text verbatim): "1- cambiar el
  `Movies in your library — playable as soon as the media is ready.` a
  `Categorized Movies` 2- quitar `Movies in your library — playable as
  soon as the media is ready.` 3- quitar el texto de la lista al lado
  derecho del btn `all list`, dejar el texto junto con el `Library` asi ->
  `Library: {list}` ej: `Library: Terror` 4- el dropdown no tiene un style
  acorde al theme". Applied: pagehead subtitle becomes "Categorized
  Movies" with lists and disappears without them (1+2); the open list is
  titled `Library: {name}` in the pagehead and the listbar keeps only the
  back button (3); the lists dropdown gets a theme-aware `.listmenu` skin
  (input/panel/active vars) without touching the Browse genre filter (4).
- **L6 (2026-12-07)** — Second review on the deployed build, verbatim: "1-
  pero mira el tipo de letra no es igual, que use la misma que esta abajo
  `Movies without a list` en `Categorized Movies`. 2- es redundante el
  `Categorized Movies` dentro de una lista, quitar ese texto. 3- el
  dropdown en estado dispay sigue sir ser acorde a los btns de los lados.
  cuando despliega la lista si esta bn (aca revisar por theme). 4- que los
  card de listas tenga el mismo width de los cards de peli ocupa mucho
  espacio actualemente". Applied: "Categorized Movies" moved from the
  pagehead to a section label above the cards with the same
  `field__label` style as "Movies without a list", shown only on the
  overview (1+2); the dropdown trigger is now `btn btn--ghost btn--xl`
  like its neighbours (3; the open panel uses --panel/--accent, which
  Classic, Biomech and Videoclub all define); list cards share the
  `.libgrid` columns of the movie cards with a 4:3 shape (4).
