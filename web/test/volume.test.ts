import { describe, it, expect, vi } from 'vitest';
import {
  AUDIO_STORAGE_KEY,
  DEFAULT_AUDIO_PREFS,
  readAudioPrefs,
  saveAudioPrefs,
  setMuted,
  setVolume,
  type KeyValueStore,
} from '../src/lib/volume';

/** Minimal stand-in for localStorage, so no DOM is needed. */
function fakeStore(initial: Record<string, string> = {}): KeyValueStore {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe('readAudioPrefs', () => {
  it('falls back to full volume when nothing is stored', () => {
    expect(readAudioPrefs(fakeStore())).toEqual(DEFAULT_AUDIO_PREFS);
    expect(readAudioPrefs(null)).toEqual(DEFAULT_AUDIO_PREFS);
    expect(readAudioPrefs(undefined)).toEqual(DEFAULT_AUDIO_PREFS);
  });

  it('reads the remembered volume and mute state', () => {
    const store = fakeStore({
      [AUDIO_STORAGE_KEY]: JSON.stringify({ volume: 0.35, muted: true }),
    });
    expect(readAudioPrefs(store)).toEqual({ volume: 0.35, muted: true });
  });

  it('survives corrupted or out-of-range storage', () => {
    expect(
      readAudioPrefs(fakeStore({ [AUDIO_STORAGE_KEY]: 'not json' })),
    ).toEqual(DEFAULT_AUDIO_PREFS);
    expect(
      readAudioPrefs(fakeStore({ [AUDIO_STORAGE_KEY]: '"text"' })),
    ).toEqual(DEFAULT_AUDIO_PREFS);
    expect(
      readAudioPrefs(fakeStore({ [AUDIO_STORAGE_KEY]: '{"volume":"loud"}' })),
    ).toEqual(DEFAULT_AUDIO_PREFS);
    expect(
      readAudioPrefs(fakeStore({ [AUDIO_STORAGE_KEY]: '{"volume":7}' })),
    ).toEqual({ volume: 1, muted: false });
    expect(
      readAudioPrefs(fakeStore({ [AUDIO_STORAGE_KEY]: '{"volume":-2}' })),
    ).toEqual({ volume: 0, muted: false });
  });

  it('treats a storage that throws (private mode) as empty', () => {
    const store: KeyValueStore = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => undefined,
    };
    expect(readAudioPrefs(store)).toEqual(DEFAULT_AUDIO_PREFS);
  });
});

describe('saveAudioPrefs', () => {
  it('round-trips through readAudioPrefs', () => {
    const store = fakeStore();
    saveAudioPrefs(store, { volume: 0.4, muted: true });
    expect(readAudioPrefs(store)).toEqual({ volume: 0.4, muted: true });
  });

  it('never throws when storage is unavailable', () => {
    const setItem = vi.fn(() => {
      throw new Error('quota');
    });
    expect(() =>
      saveAudioPrefs(
        { getItem: () => null, setItem },
        { volume: 1, muted: false },
      ),
    ).not.toThrow();
    expect(() => saveAudioPrefs(null, DEFAULT_AUDIO_PREFS)).not.toThrow();
  });
});

describe('setVolume / setMuted', () => {
  it('clamps the volume into 0..1 and unmutes', () => {
    expect(setVolume({ volume: 0.2, muted: true }, 0.6)).toEqual({
      volume: 0.6,
      muted: false,
    });
    expect(setVolume({ volume: 0.2, muted: true }, 5)).toEqual({
      volume: 1,
      muted: false,
    });
    expect(setVolume({ volume: 0.2, muted: false }, -1)).toEqual({
      volume: 0,
      muted: false,
    });
  });

  it('mutes without losing the remembered volume', () => {
    const muted = setMuted({ volume: 0.45, muted: false }, true);
    expect(muted).toEqual({ volume: 0.45, muted: true });
    expect(setMuted(muted, false)).toEqual({ volume: 0.45, muted: false });
  });

  it('does not leave a muted stream at zero volume', () => {
    // Unmuting after the volume was dragged to 0 restores something audible.
    expect(setMuted({ volume: 0, muted: true }, false).volume).toBe(0.5);
  });
});
