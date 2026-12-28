import { describe, it, expect } from 'vitest';
import {
  DEFAULT_THEME,
  THEMES,
  THEME_STORAGE_KEY,
  activateTheme,
  applyTheme,
  isThemeId,
  readThemeCache,
  resolveTheme,
  themeById,
  themeStorage,
  writeThemeCache,
} from '../src/lib/themes';

/** The slice of `localStorage` the cache helpers are allowed to use. */
interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** An in-memory `localStorage`, so the tests never touch a real one. */
function memoryStorage(initial: Record<string, string> = {}): StorageLike & {
  values: Record<string, string>;
} {
  const values = { ...initial };
  return {
    values,
    getItem: (key) => (key in values ? values[key] : null),
    setItem: (key, value) => {
      values[key] = value;
    },
  };
}

/** A browser that refuses storage (private mode, a full quota). */
function blockedStorage(): StorageLike {
  const fail = () => {
    throw new Error('storage is disabled');
  };
  return { getItem: fail, setItem: fail };
}

/** The smallest DOM node `applyTheme` needs. */
function fakeRoot(): { attributes: Record<string, string>; setAttribute(n: string, v: string): void } {
  const attributes: Record<string, string> = {};
  return {
    attributes,
    setAttribute(name, value) {
      attributes[name] = value;
    },
  };
}

describe('theme registry', () => {
  it('lists every theme in display order, starting with the default', () => {
    expect(THEMES.map((theme) => theme.id)).toEqual([
      'classic',
      'videoclub',
    ]);
    expect(DEFAULT_THEME).toBe('classic');
    expect(THEMES[0].id).toBe(DEFAULT_THEME);
  });

  it('gives every theme a label and a description for the cards', () => {
    for (const theme of THEMES) {
      expect(theme.label, theme.id).not.toBe('');
      expect(theme.description, theme.id).not.toBe('');
    }
  });

  it('keeps the ids unique', () => {
    const ids = THEMES.map((theme) => theme.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('looks a theme up by id and falls back to the default', () => {
    expect(themeById('videoclub').label).toBe('Videoclub');
    expect(themeById('neon')).toBe(THEMES[0]);
    expect(themeById('')).toBe(THEMES[0]);
  });

  it('no longer offers biomech: it resolves to the default theme', () => {
    expect(isThemeId('biomech')).toBe(false);
    expect(resolveTheme('biomech')).toBe(DEFAULT_THEME);
    expect(themeById('biomech')).toBe(THEMES[0]);
  });
});

describe('resolveTheme', () => {
  it('keeps a known theme', () => {
    expect(resolveTheme('classic')).toBe('classic');
    expect(resolveTheme('videoclub')).toBe('videoclub');
  });

  it('answers the default for anything a server or a cache can send', () => {
    for (const value of [undefined, null, '', 'neon', 'BIOMECH', 3, {}, []]) {
      expect(resolveTheme(value)).toBe(DEFAULT_THEME);
    }
  });

  it('recognises only the registered ids', () => {
    expect(isThemeId('videoclub')).toBe(true);
    expect(isThemeId('neon')).toBe(false);
    expect(isThemeId(undefined)).toBe(false);
  });
});

describe('theme cache', () => {
  it('round-trips the active theme through the storage', () => {
    const storage = memoryStorage();
    expect(writeThemeCache(storage, 'videoclub')).toBe(true);
    expect(storage.values[THEME_STORAGE_KEY]).toBe('videoclub');
    expect(readThemeCache(storage)).toBe('videoclub');
  });

  it('answers null for a missing or unknown entry', () => {
    expect(readThemeCache(memoryStorage())).toBeNull();
    expect(readThemeCache(memoryStorage({ [THEME_STORAGE_KEY]: 'neon' }))).toBeNull();
  });

  it('survives a browser that refuses storage', () => {
    const storage = blockedStorage();
    expect(readThemeCache(storage)).toBeNull();
    expect(writeThemeCache(storage, 'classic')).toBe(false);
    expect(readThemeCache(null)).toBeNull();
    expect(writeThemeCache(undefined, 'classic')).toBe(false);
  });

  it('never stores an unknown theme', () => {
    const storage = memoryStorage();
    expect(writeThemeCache(storage, 'neon' as never)).toBe(false);
    expect(storage.values[THEME_STORAGE_KEY]).toBeUndefined();
  });
});

describe('themeStorage', () => {
  it('answers null when there is no browser storage', () => {
    expect(themeStorage()).toBeNull();
  });

  it('answers null instead of throwing when the browser blocks it', () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'localStorage',
    );
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    try {
      expect(themeStorage()).toBeNull();
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, 'localStorage', descriptor);
      } else {
        Reflect.deleteProperty(globalThis, 'localStorage');
      }
    }
  });
});

describe('applyTheme', () => {
  it('puts the theme on data-theme, keeping the last known value', () => {
    const root = fakeRoot();
    applyTheme(root, 'videoclub');
    expect(root.attributes['data-theme']).toBe('videoclub');
    applyTheme(root, 'classic');
    expect(root.attributes['data-theme']).toBe('classic');
  });

  it('applies the default for an unknown theme instead of clearing it', () => {
    const root = fakeRoot();
    applyTheme(root, 'neon' as never);
    expect(root.attributes['data-theme']).toBe(DEFAULT_THEME);
  });

  it('applies and caches in one step', () => {
    const root = fakeRoot();
    const storage = memoryStorage();
    activateTheme(root, storage, 'videoclub');
    expect(root.attributes['data-theme']).toBe('videoclub');
    expect(readThemeCache(storage)).toBe('videoclub');
    // A blocked storage must not stop the theme from being applied.
    activateTheme(root, blockedStorage(), 'videoclub');
    expect(root.attributes['data-theme']).toBe('videoclub');
  });
});
