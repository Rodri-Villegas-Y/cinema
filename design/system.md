# Cinema design system (synced from source)

Source: `web/src/styles.css` (read-only sync). Only values found there.

## Colors

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `--bg` | `#08080c` | Page background | `web/src/styles.css` |
| `--bg-soft` | `#12121a` | Cards, panels | `web/src/styles.css` |
| `--bg-hover` | `#21222f` | Hover surfaces | `web/src/styles.css` |
| `--line` | `#2c2d3d` | Borders, separators | `web/src/styles.css` |
| `--text` | `#f5f5f8` | Body text | `web/src/styles.css` |
| `--muted` | `#a7a8bc` | Secondary text, metadata | `web/src/styles.css` |
| `--accent` | `#e50914` | Primary action, brand red | `web/src/styles.css` |
| `--accent-hover` | `#ff1f2b` | Primary hover | `web/src/styles.css` |
| `--focus` | `#64b5ff` | Keyboard / TV-pointer focus ring | `web/src/styles.css` |

Body background: two radial glows, `rgba(229, 9, 20, 0.22)` top-left and
`rgba(70, 110, 255, 0.16)` top-right, over `--bg` (`web/src/styles.css`).

## Badge tones

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `.badge` | `#1a1a25` bg, `--line` border, `--muted` text | Neutral state | `web/src/styles.css` |
| `.badge--ready` | `#c9f7d4` on `rgba(38, 160, 85, 0.22)` | Ready | `web/src/styles.css` |
| `.badge--busy` | `#cfe4ff` on `rgba(70, 110, 255, 0.22)` | Downloading / processing | `web/src/styles.css` |
| `.badge--warn` | `#ffd9a8` on `rgba(229, 140, 9, 0.2)` | Pending / stalled | `web/src/styles.css` |
| `.badge--error` | `#ffc9cd` on `rgba(229, 9, 20, 0.18)` | Failed | `web/src/styles.css` |

## Typography

| Token | Value | Source |
| --- | --- | --- |
| `font-family` | `'Segoe UI', 'Noto Sans', system-ui, -apple-system, sans-serif` | `web/src/styles.css` |
| `html font-size` | `20px` (TV-first: 1rem = 20px) | `web/src/styles.css` |
| `.badge font-size` | `0.8rem`, weight 600 | `web/src/styles.css` |

## Radius and shadow

| Token | Value | Source |
| --- | --- | --- |
| `--radius` | `14px` | `web/src/styles.css` |
| `--shadow` | `0 18px 40px rgba(0, 0, 0, 0.55)` | `web/src/styles.css` |
| `.badge radius` | `999px` (pill) | `web/src/styles.css` |

## Component rules

- `.topbar`: brand + nav (Dashboard, Browse, Library, Settings) + user state.
- `.btn` / `.btn--primary` (accent red) / `.btn--ghost` / `.btn--xl` (TV).
- `.card`: poster card for Browse (poster, title, meta), scales on hover/focus.
- `.libcard`: Library card, text only today (title, year, quality, badges).
- `.badge`: pill, label always visible (status is never color-only).
- TV-first: large hit targets, visible focus ring in `--focus`.
