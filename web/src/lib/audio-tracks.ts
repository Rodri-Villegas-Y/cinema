/**
 * Audio track decisions, kept pure so they are testable without a DOM (S2).
 *
 * A release can carry several audio tracks and the original-language one is
 * often the *second*, so the player lists what Jellyfin reports and lets the
 * user pick. The choice is remembered per movie, like the volume and the
 * subtitle language (`lib/volume.ts`, `lib/subtitles.ts`), with the same
 * guarded storage: a browser that refuses `localStorage` still plays, it just
 * forgets which track was chosen.
 */

import type { AudioTrack } from './api';
import type { KeyValueStore } from './volume';

/** The backend's shape, re-exported so a caller needs one import. */
export type { AudioTrack };

/**
 * `localStorage` prefix, one key per library item. Deliberately NOT the volume
 * key (`cinema.player.audio`): that one holds the whole volume preference.
 */
export const AUDIO_TRACK_STORAGE_PREFIX = 'cinema.player.track.';

/** ISO 639-1 and 639-2 codes → the name people read. */
const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  eng: 'English',
  es: 'Spanish',
  spa: 'Spanish',
  pt: 'Portuguese',
  por: 'Portuguese',
  fr: 'French',
  fre: 'French',
  fra: 'French',
  de: 'German',
  ger: 'German',
  deu: 'German',
  it: 'Italian',
  ita: 'Italian',
  ja: 'Japanese',
  jpn: 'Japanese',
  ko: 'Korean',
  kor: 'Korean',
  zh: 'Chinese',
  chi: 'Chinese',
  zho: 'Chinese',
  ru: 'Russian',
  rus: 'Russian',
  hi: 'Hindi',
  hin: 'Hindi',
  ar: 'Arabic',
  ara: 'Arabic',
  nl: 'Dutch',
  dut: 'Dutch',
  nld: 'Dutch',
  pl: 'Polish',
  pol: 'Polish',
  tr: 'Turkish',
  tur: 'Turkish',
  sv: 'Swedish',
  swe: 'Swedish',
  no: 'Norwegian',
  nor: 'Norwegian',
  da: 'Danish',
  dan: 'Danish',
  fi: 'Finnish',
  fin: 'Finnish',
  cs: 'Czech',
  cze: 'Czech',
  ces: 'Czech',
  el: 'Greek',
  gre: 'Greek',
  ell: 'Greek',
  he: 'Hebrew',
  heb: 'Hebrew',
  hu: 'Hungarian',
  hun: 'Hungarian',
  id: 'Indonesian',
  ind: 'Indonesian',
  th: 'Thai',
  tha: 'Thai',
  uk: 'Ukrainian',
  ukr: 'Ukrainian',
  vi: 'Vietnamese',
  vie: 'Vietnamese',
  ro: 'Romanian',
  rum: 'Romanian',
  ron: 'Romanian',
  bg: 'Bulgarian',
  bul: 'Bulgarian',
  fa: 'Persian',
  per: 'Persian',
  fas: 'Persian',
  ms: 'Malay',
  may: 'Malay',
  msa: 'Malay',
  tl: 'Tagalog',
  tgl: 'Tagalog',
  ca: 'Catalan',
  cat: 'Catalan',
  hr: 'Croatian',
  hrv: 'Croatian',
  sr: 'Serbian',
  srp: 'Serbian',
  sk: 'Slovak',
  slo: 'Slovak',
  slk: 'Slovak',
  sl: 'Slovenian',
  slv: 'Slovenian',
  et: 'Estonian',
  est: 'Estonian',
  lv: 'Latvian',
  lav: 'Latvian',
  lt: 'Lithuanian',
  lit: 'Lithuanian',
};

/** `localStorage`, or `null` when merely touching it throws. */
export function audioTrackStore(): KeyValueStore | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** Readable name of a language code (`kor`, `ko`, `pt-BR`); `null` if unknown. */
export function languageName(code: string | null | undefined): string | null {
  const base = (code ?? '').trim().toLowerCase().split(/[-_]/)[0];
  if (!base) return null;
  return LANGUAGE_NAMES[base] ?? null;
}

/** `Stereo` for 2 channels, `5.1` for 6, the raw count otherwise. */
export function channelLabel(channels: number): string {
  if (!Number.isFinite(channels) || channels <= 0) return '';
  if (channels === 1) return 'Mono';
  if (channels === 2) return 'Stereo';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  return `${channels} ch`;
}

/**
 * The name of the track in the menu: the backend's label, else the language,
 * else its stream index (a file whose metadata is empty).
 */
export function audioTrackLabel(track: AudioTrack): string {
  const label = track.label.trim();
  if (label) return label;
  return languageName(track.language) ?? `Track ${track.index}`;
}

/** Second line of a menu row: `English · AC3 5.1` (only what is known). */
export function audioTrackDetail(track: AudioTrack): string {
  return [
    languageName(track.language),
    [track.codec.toUpperCase(), channelLabel(track.channels)]
      .filter((part) => part !== '')
      .join(' '),
  ]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
}

/**
 * The track a negotiation without a choice plays: Jellyfin's default stream,
 * else the first one, else nothing (the file has no audio stream at all).
 */
export function defaultAudioIndex(
  tracks: readonly AudioTrack[],
): number | null {
  if (tracks.length === 0) return null;
  return (tracks.find((track) => track.isDefault) ?? tracks[0]).index;
}

/**
 * The remembered choice resolved against the file: an index the file no longer
 * has falls back to the default, so a replaced version never starts silent.
 */
export function resolveAudioIndex(
  tracks: readonly AudioTrack[],
  remembered: number | null | undefined,
): number | null {
  if (
    typeof remembered === 'number' &&
    Number.isInteger(remembered) &&
    tracks.some((track) => track.index === remembered)
  ) {
    return remembered;
  }
  return defaultAudioIndex(tracks);
}

/** The remembered stream index of one movie, or `null` (default/never chosen). */
export function readAudioIndex(
  store: KeyValueStore | null | undefined,
  itemId: number,
): number | null {
  if (!store) return null;
  let raw: string | null;
  try {
    raw = store.getItem(`${AUDIO_TRACK_STORAGE_PREFIX}${itemId}`);
  } catch {
    return null;
  }
  const value = (raw ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  const index = Number.parseInt(value, 10);
  return Number.isSafeInteger(index) ? index : null;
}

/** `null` forgets the choice: the movie starts on the file's default track. */
export function saveAudioIndex(
  store: KeyValueStore | null | undefined,
  itemId: number,
  index: number | null,
): void {
  if (!store) return;
  try {
    store.setItem(
      `${AUDIO_TRACK_STORAGE_PREFIX}${itemId}`,
      index === null ? '' : String(index),
    );
  } catch {
    // A denied or full store only costs the next session its choice.
  }
}
