/**
 * Remembered volume/mute state for the player.
 *
 * The TV has no keyboard and the remote is a pointer, so every session used to
 * start at full volume. The last level and mute state are kept in
 * `localStorage`, but storage can be missing (SSR, private mode) or throw
 * (quota, denied access), so it is injected here and every access is guarded:
 * a browser that refuses storage still plays, it just forgets.
 */

export const AUDIO_STORAGE_KEY = 'cinema.player.audio';

/** Restored when unmuting a stream whose volume had been dragged to 0. */
export const FALLBACK_UNMUTE_VOLUME = 0.5;

export interface AudioPrefs {
  /** 0..1. */
  volume: number;
  muted: boolean;
}

export const DEFAULT_AUDIO_PREFS: AudioPrefs = { volume: 1, muted: false };

/** The two `localStorage` methods this module uses. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** `localStorage`, or `null` when merely touching it throws. */
export function audioStore(): KeyValueStore | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return DEFAULT_AUDIO_PREFS.volume;
  return Math.min(Math.max(volume, 0), 1);
}

export function readAudioPrefs(
  store: KeyValueStore | null | undefined,
): AudioPrefs {
  if (!store) return { ...DEFAULT_AUDIO_PREFS };

  let raw: string | null;
  try {
    raw = store.getItem(AUDIO_STORAGE_KEY);
  } catch {
    return { ...DEFAULT_AUDIO_PREFS };
  }
  if (raw === null) return { ...DEFAULT_AUDIO_PREFS };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_AUDIO_PREFS };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { ...DEFAULT_AUDIO_PREFS };
  }

  const { volume, muted } = parsed as { volume?: unknown; muted?: unknown };
  if (typeof volume !== 'number' || !Number.isFinite(volume)) {
    return { ...DEFAULT_AUDIO_PREFS };
  }
  return { volume: clampVolume(volume), muted: muted === true };
}

export function saveAudioPrefs(
  store: KeyValueStore | null | undefined,
  prefs: AudioPrefs,
): void {
  if (!store) return;
  try {
    store.setItem(
      AUDIO_STORAGE_KEY,
      JSON.stringify({ volume: clampVolume(prefs.volume), muted: prefs.muted }),
    );
  } catch {
    // A full or denied store only costs the next session its volume.
  }
}

/** A new volume from the slider; dragging the slider also unmutes. */
export function setVolume(prefs: AudioPrefs, volume: number): AudioPrefs {
  return { ...prefs, volume: clampVolume(volume), muted: false };
}

/** Mute keeps the remembered level so unmuting restores it. */
export function setMuted(prefs: AudioPrefs, muted: boolean): AudioPrefs {
  if (muted) return { ...prefs, muted: true };
  const volume = prefs.volume > 0 ? prefs.volume : FALLBACK_UNMUTE_VOLUME;
  return { volume, muted: false };
}
