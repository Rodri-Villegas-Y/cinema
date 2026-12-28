# Cinema design system (synced from source)

Source: `web/src/styles.css` (read-only sync) for app tokens and rules; the
artboards share the same tokens through the `.b-*` badge aliases in
`design/cinema-themes/_src/gen.py`.

## Colors

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `--bg` | `#070a17` | Page background | `web/src/styles.css` |
| `--bg-soft` | `#0f1631` | Cards, panels | `web/src/styles.css` |
| `--bg-hover` | `#1b2649` | Hover surfaces | `web/src/styles.css` |
| `--line` | `#2b3966` | Borders, separators | `web/src/styles.css` |
| `--text` | `#f2f5ff` | Body text | `web/src/styles.css` |
| `--muted` | `#9fb0d8` | Secondary text, metadata | `web/src/styles.css` |
| `--accent` | `#3b6fe0` | Primary action, brand blue | `web/src/styles.css` |
| `--accent-hover` | `#5b8cff` | Primary hover | `web/src/styles.css` |
| `--accent-cyan` | `#22d3ee` | Ready / cyan badge tone | `web/src/styles.css` |
| `--accent-violet` | `#8b5cf6` | Downloading / processing / AI badge tone | `web/src/styles.css` |
| `--focus` | `#67e8f9` | Keyboard / TV-pointer focus ring | `web/src/styles.css` |

Body background: three radial glows over `--bg`: `rgba(59, 111, 224, 0.34)`
at `15% -10%`, `rgba(34, 211, 238, 0.2)` at `100% 0%` and
`rgba(139, 92, 246, 0.26)` at `70% 110%` (`web/src/styles.css`).

## Badge tones

One pill family: `.badge` is a 999px pill with an uppercase bold label
(`text-transform: uppercase; font-weight: 700; letter-spacing: 0.04em`) in
`--text`. A single `--badge-tone` token drives the border
(`color-mix(in srgb, <tone> 62%, transparent)`), the 16% translucent fill and
the icon colour. The label is always visible, so a state is never colour-only.

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `.badge` (base) | `--muted` fallback; border 62%, fill 16%, text `--text` | Neutral pill container | `web/src/styles.css` |
| `.badge--muted` / `.b-muted` | `var(--muted)` `#9fb0d8` | Neutral, not downloaded, subtitles queued | `web/src/styles.css` |
| `.b-lib` | `var(--muted)` `#9fb0d8` | In library | `design/cinema-themes/_src/gen.py` |
| `.badge--ready` / `.b-ready` | `var(--accent-cyan)` `#22d3ee` | Ready, Recommended | `web/src/styles.css` |
| `.badge--busy` / `.b-busy` | `var(--accent-violet)` `#8b5cf6` | Downloading / processing | `web/src/styles.css` |
| `.b-subs` | `var(--accent)` `#3b6fe0` | Subtitles ready | `design/cinema-themes/_src/gen.py` |
| `.b-ai` | `var(--accent-violet)` `#8b5cf6` | AI subtitles | `design/cinema-themes/_src/gen.py` |
| `.b-watch` | `#c08bff` | Watched pill in the detail proposal | `design/cinema-themes/_src/gen.py` |
| `.badge--warn` / `.b-warn` | `#ffb454` | Stalled / no release | `web/src/styles.css` |
| `.badge--error` / `.b-err` | `#ff5d73` | Failed | `web/src/styles.css` |

## Typography

| Token | Value | Source |
| --- | --- | --- |
| `font-family` | `'Segoe UI', 'Noto Sans', system-ui, -apple-system, sans-serif` | `web/src/styles.css` |
| `html font-size` | `20px` (TV-first: 1rem = 20px) | `web/src/styles.css` |
| `.badge font-size` | `0.72rem`, weight 700, uppercase, `letter-spacing: 0.04em` | `web/src/styles.css` |

## Radius and shadow

| Token | Value | Source |
| --- | --- | --- |
| `--radius` | `14px` | `web/src/styles.css` |
| `--shadow` | `0 18px 40px rgba(0, 0, 0, 0.55)` | `web/src/styles.css` |
| `.badge radius` | `999px` (pill) | `web/src/styles.css` |

## Component rules

- `.topbar`: brand + nav (Dashboard, Browse, Library, Settings) + user state.
- `.btn` / `.btn--primary` (accent blue `#3b6fe0`, hover `#5b8cff`) /
  `.btn--ghost` / `.btn--xl` (TV). Pill shape in Classic.
- `.card`: poster card for Browse (poster, title, meta), lifts on hover/focus.
- `.libcard`: Library card with a poster hero plus title/year/quality/badges;
  lifts on hover/focus like Browse cards (`translateY(-4px) scale(1.03)`,
  focus ring, poster shadow).
- `.badge`: uppercase tone pills driven by `--badge-tone`; the label is always
  visible (status is never colour-only).
- `.scroll-arrow`: shared carousel arrows for Dashboard rows and the Library
  shelf; arrows are hidden (`opacity: 0`, no pointer events) at the edges when
  disabled.
- Detail proposal (`08-detail-actions.html`): one pill family for availability
  and media/subtitle states, availability chip separate from media state,
  selectable release cards with a 2px accent border + 3px ring when picked,
  and dropdowns on panel tokens (`--panel`, `--panel-line`, `--panel-text`)
  with radius 12, shadow and 48px option rows.
- TV-first: large hit targets, visible focus ring in `--focus`.
