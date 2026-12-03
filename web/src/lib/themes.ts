/**
 * The UI theme registry (T10, S1).
 *
 * One list is the single source of truth: the Settings cards, the startup
 * apply and the docs all read it. Adding an N-th theme is one entry here, its
 * CSS block under `[data-theme='<id>']` in `web/src/themes.css` (and, when it
 * has artwork, one line in that block's `--backdrop` token).
 *
 * The active theme is a server-wide setting (`uiTheme` in `/api/settings`) and
 * it is mirrored in `localStorage` so a reload paints the right theme before
 * the API answers — a TV browser would otherwise flash the default.
 */

export type ThemeId = 'classic' | 'biomech' | 'videoclub';

export interface Theme {
  id: ThemeId;
  /** Name on the Settings card. */
  label: string;
  /** One-line description under the name. */
  description: string;
}

/** Every theme, in the order the Settings screen shows them. */
export const THEMES: readonly Theme[] = [
  {
    id: 'classic',
    label: 'Classic',
    description: "Today's look: dark, red accent, minimal",
  },
  {
    id: 'biomech',
    label: 'Biomech',
    description: 'Dark organic sci-fi, teal glow, ribbed frame',
  },
  {
    id: 'videoclub',
    label: 'Videoclub',
    description: '80s rental store: neon, VHS shelves, paper filters',
  },
];

/** The theme used until the server answers, and for any unknown id. */
export const DEFAULT_THEME: ThemeId = 'classic';

/** Key of the `localStorage` mirror (versioned, so a shape change is safe). */
export const THEME_STORAGE_KEY = 'cinema.theme';

/** The slice of `localStorage` these helpers use. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The element the theme is applied to (`<html>` in the app). */
export interface ThemeRoot {
  setAttribute(name: string, value: string): void;
}

/** True when `value` is a registered theme id. */
export function isThemeId(value: unknown): value is ThemeId {
  return (
    typeof value === 'string' && THEMES.some((theme) => theme.id === value)
  );
}

/**
 * The theme to render for any value the server, the cache or a URL can carry:
 * a known id stays, everything else falls back to the default.
 */
export function resolveTheme(value: unknown): ThemeId {
  return isThemeId(value) ? value : DEFAULT_THEME;
}

/** The registry entry for `id`; an unknown id answers the default entry. */
export function themeById(id: string): Theme {
  const found = THEMES.find((theme) => theme.id === id);
  return found ?? (THEMES.find((theme) => theme.id === DEFAULT_THEME) as Theme);
}

/**
 * Put the theme on the root element as `data-theme`. It always writes a valid
 * id, so a bad value can never leave the app without a theme.
 */
export function applyTheme(root: ThemeRoot, theme: unknown): void {
  root.setAttribute('data-theme', resolveTheme(theme));
}

/**
 * The browser's `localStorage`, or `null` when touching it throws (a TV in a
 * privacy mode) or there is none (a unit test in node).
 */
export function themeStorage(): StorageLike | null {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Apply and mirror in `localStorage`. A browser that refuses storage (private
 * mode, a full quota) must not stop the theme from being applied, so every
 * storage access is best-effort.
 */
export function activateTheme(
  root: ThemeRoot,
  storage: StorageLike | null | undefined,
  theme: unknown,
): void {
  const id = resolveTheme(theme);
  applyTheme(root, id);
  writeThemeCache(storage, id);
}

/** The cached theme, or `null` when there is none (or storage is unusable). */
export function readThemeCache(
  storage: StorageLike | null | undefined,
): ThemeId | null {
  if (!storage) return null;
  try {
    const stored = storage.getItem(THEME_STORAGE_KEY);
    return isThemeId(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** Mirror `theme` in storage; `false` when it was refused or is not a theme. */
export function writeThemeCache(
  storage: StorageLike | null | undefined,
  theme: unknown,
): boolean {
  if (!storage || !isThemeId(theme)) return false;
  try {
    storage.setItem(THEME_STORAGE_KEY, theme);
    return true;
  } catch {
    return false;
  }
}
