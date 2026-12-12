# Cinema — Mobile (phone) responsive refactor

Phone mode for every screen and for the player, so the phone can drive
playback mirrored to the TV. Branch `feat/mobile-responsive`. Workers read this
file until `## Log`, plus `AGENTS.md` and `docs/ARCHITECTURE.md`, first.

## Specs

- **S1 — Buttons sized for a phone.** "los bts son grandes"
- **S2 — No page drift.** "la pantalla se puede correr y mover para todos
  lados"
- **S3 — Every player control reachable.** "el reproductor no muestra todos
  los bts es horrible el responsive"
- **S4 — Subtitles at the same relative size.** "note que los subtitulos son
  mas grandes que cuando se visualizan desde el PC o TV hay que tener todo
  esto en cuenta"
- **S5 — Player phone mode.** "el reproductor tambien debe aplicar modo celu."
- **S6 — Mirroring use case.** "desde la tv del navegador no se estan
  reproduciendo los videos por un tema de la tv no de la app, entonces desde
  el celu hago mirror a la tv para reproducir y salva, pero la UX/UI no
  ayuda"
- **S7 — Overall.** "hay que mejorar al 100%"

Constraint (AGENTS.md, not a new requirement): TV and PC layouts keep their
current behaviour; phone rules apply only under the phone breakpoints.

## Tasks

| ID | Specs | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S5 | `gentle-ai-explore` (read-only): audit at 360x740, 390x844, 844x390; list every horizontal-overflow source (fixed widths, `100vw`, wide rows, `width: max-content`), oversized controls, and player rows that clip; `path:line` evidence into Log | pending | — |
| T2 | S1, S2, S7 | inline: phone foundation — breakpoints (`max-width: 600px`, landscape `max-height: 500px`), smaller root font on phones (today 20px TV / 17px at ≤900px), `overflow-x: clip` + `min-width: 0` fixes from T1, `viewport-fit=cover` + safe-area insets, compact TopBar | done | 797b54b + next |
| T3 | S1, S2, S7 | inline: screens at phone width — Browse/Dashboard/Library grids (2-col posters), CinemaRow scroll, Detail, Settings, dialogs (Release/Remove/Trailer/Lists) as full-width sheets; OnScreenKeyboard not shown on touch devices | done | 797b54b + next |
| T4 | S3, S5, S6 | inline: player phone mode — stage fills the width (landscape: full screen), single compact control row (icons only, no labels, volume slider hidden on touch), Audio/CC menus as bottom sheets inside the stage, tap toggles controls, best-effort landscape lock on fullscreen | done | 797b54b + next |
| T5 | S4 | inline, test-first: move the cue font-size rule (`styles.css` `.player__cues` `clamp(1.2rem, h*0.046, 2.2rem)`) into a tested `web/src/lib/` helper; floor must not override the 4.6 % proportion on a phone-sized picture | done | (this commit) |
| T6 | S1-S7 | inline verify: web test + typecheck + build; visual check at 360x740, 390x844, 844x390 and 1920x1080 (TV unchanged); docs (`README.md`/`docs/`) mention phone mode | done | next |

## Log

- **L1 (user request, verbatim):** "planifica con ODD y rama nueva, un
  refactor al modo responsive o modo celular, esta horrible el responsive, los
  bts son grandes, la pantalla se puede correr y mover para todos lados, el
  reproductor no muestra todos los bts es horrible el responsive, hay que
  mejorar al 100% porque. paso que desde la tv del navegador no se estan
  reproduciendo los videos por un tema de la tv no de la app, entonces desde
  el celu hago mirror a la tv para reproducir y salva, pero la UX/UI no
  ayuda, aparte note que los subtitulos son mas grandes que cuando se
  visualizan desde el PC o TV hay que tener todo esto en cuenta el
  reproductor tambien debe aplicar modo celu."
- **L2 (planning evidence):** `web/src/styles.css` sets `html { font-size:
  20px }` (TV scale) and only one `@media (max-width: 900px)` (17px, detail
  column, libgrid 1-col); `themes.css` has one more at 900px. No phone
  breakpoint exists. `.player__stage--fullscreen` uses `width: 100vw`
  (`styles.css:1322`), a known horizontal-scroll source on mobile.
- **L3 (S4 root cause hypothesis):** `.player__cues` font-size is
  `clamp(1.2rem, picture-height * 0.046, 2.2rem)`. On a phone in portrait the
  16:9 picture is ~220px tall → 4.6 % ≈ 10px, but the floor 1.2rem × 17px ≈
  20px wins: subtitles are ~2x their proportional size, unlike PC/TV where
  the proportion governs. T5 must confirm with a RED test.
- **L4 (branch state):** branch created from `main` at `ea5efba`. The working
  tree already carried 34 modified files whose diff is line endings only
  (`git diff --ignore-cr-at-eol` is empty); they are not part of this feature
  and must not be staged in its commits.
- **L5 (T1 audit, condensed):** phone root is 17px (≤900px rule). Overflow:
  keypad row 503px in a 248px panel (`styles.css:962-978`), dropdown/picker
  panels `max(18rem,100%)` (`:511-527`), `.detail__art` 15rem, fullscreen
  `100vw/100vh` (`:1320`), no `viewport-fit`, no `overscroll-behavior`. Topbar
  demands ~775px at 360 (`:146-207`). Player row wraps to 3 lines (~250px
  controls in a 172px stage), CC/Audio menus (`min-width 15rem`, abs, clipped
  by stage `overflow:hidden`) at `:1688-1705`; tap = play + show controls,
  touch never sets `pointerOverControls`. S4 confirmed: floor 1.2rem (20.4px)
  vs 4.6% of picture = 7.9px @360 (2.6x); TV 28.8px unaffected.
  OnScreenKeyboard always rendered (`LoginScreen.tsx:78`).
- **L6 (T6 verification):** web typecheck + 367 vitest + build green.
  Headless Chromium (playwright-core, mocked API, vite dev) at 360x740,
  390x844, 844x390 and TV 1536x749: no page-level horizontal overflow on
  dashboard/browse/library/settings/player/login; player controls in one row
  (btn right edges <= 350px at 360), CC menu as bottom sheet, landscape stage
  = 844x390 (fix: fixed full-viewport stage added after first run showed
  474px). TV player geometry unchanged. Not verified on a real phone/iOS or
  with the real Jellyfin stream; orientation lock is best-effort.
- **L7 (independent verify, Risk: item 3):** typecheck/build/vitest green
  (baseline 361 -> 367 tests). TV cue size proven identical to the old clamp.
  Fixed from its findings: `matchMedia` `addListener` fallback for old WebKit
  TVs; `.keypad` hidden only on narrow/short coarse screens (Android TV is
  coarse but wide); tap-reveal gated on `phone`; `rootFontPx` memoised.
  Decision: the 12px phone floor intentionally exceeds 4.6% of a <261px
  picture (7.9px would be unreadable); it is still ~2x smaller than before.
  Not verified: real phone/iOS, legacy WebKit TV, dialogs/detail visually.
