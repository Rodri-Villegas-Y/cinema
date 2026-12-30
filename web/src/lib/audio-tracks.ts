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

/** A label part that only names the codec. */
const CODEC_PART =
  /^(aac|e?-?ac-?3|dolby( digital(\+| plus)?| truehd| atmos)?|dts(-?hd)?( ma| hra)?|truehd|atmos|flac|alac|opus|vorbis|mp[23]|l?pcm)$/i;
/** A label part that only names the channel layout. */
const LAYOUT_PART = /^(mono|stereo|[1-7]\.[01]|\d+ ?ch)$/i;
/** Jellyfin localizes its flags with the server's language. */
const DEFAULT_PART = /^(default|por defecto|predeterminado|external|externo)$/i;
const LAYOUT_WORD = /(^|\s)(mono|stereo|[1-7]\.[01])(\s|$)/i;

function isTechnicalPart(part: string): boolean {
  return (
    CODEC_PART.test(part) || LAYOUT_PART.test(part) || DEFAULT_PART.test(part)
  );
}

/**
 * The two lines of an audio card. Jellyfin's label is
 * `Name (note) - Codec - Layout - Default`: the trailing technical parts are
 * dropped, the parenthesis moves to the detail, and the detail repeats nothing
 * the title already says.
 */
export function audioCardText(track: AudioTrack): {
  title: string;
  detail: string;
} {
  const parts = track.label
    .split(' - ')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  while (parts.length > 0 && isTechnicalPart(parts[parts.length - 1])) {
    parts.pop();
  }

  const notes: string[] = [];
  const name = parts
    .join(' - ')
    .replace(/\(([^()]*)\)/g, (_match, note: string) => {
      const text = note.trim();
      if (text !== '' && !isTechnicalPart(text)) notes.push(text);
      return ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();

  const language = languageName(track.language);
  const title = name || language || `Track ${track.index}`;
  const said = title.toLowerCase();
  const codec = track.codec.toUpperCase();
  const format = [
    said.includes(codec.toLowerCase()) ? '' : codec,
    LAYOUT_WORD.test(title) ? '' : channelLabel(track.channels),
  ]
    .filter((part) => part !== '')
    .join(' ');

  return {
    title,
    detail: [
      language && !said.includes(language.toLowerCase()) ? language : '',
      ...notes,
      format,
    ]
      .filter((part) => part !== '')
      .join(' · '),
  };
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

/**
 * What a track is, apart from its number. Jellyfin numbers sidecar subtitles
 * before the file's own streams, so a new subtitle shifts every audio index.
 */
export function trackKey(track: AudioTrack): string {
  return [track.language ?? '', track.codec, track.channels, track.label].join(
    '|',
  );
}

/** What to negotiate: the track wanted (`key`) and where it is believed to be. */
export interface AudioRequest {
  /** Jellyfin stream index; `null` asks for the file's default track. */
  index: number | null;
  /** `trackKey` of the wanted track; `null` when unknown or none. */
  key: string | null;
  /** How many times `nextAudioRequest` has already corrected this choice. */
  corrections?: number;
}

/** Enough for indexes that moved; a server that never settles must not loop. */
export const MAX_AUDIO_CORRECTIONS = 4;

/**
 * What to ask next now that the file's real tracks are known; `null` plays the
 * answer. An index can go stale (see `trackKey`), so the key decides: ask again
 * where the track is now, or for the default when the file no longer has it.
 * An index without a key can only be trusted.
 */
export function nextAudioRequest(
  tracks: readonly AudioTrack[],
  selected: number | null,
  request: AudioRequest,
): AudioRequest | null {
  const { index, key, corrections = 0 } = request;
  if (key === null || corrections >= MAX_AUDIO_CORRECTIONS) return null;
  const isWanted = (track: AudioTrack) => trackKey(track) === key;
  if (tracks.some((track) => track.index === selected && isWanted(track))) {
    return null;
  }
  const found = tracks.find(isWanted);
  const next = found ? found.index : null;
  return next === index
    ? null
    : { index: next, key, corrections: corrections + 1 };
}

/** The stored `index` or `index:key`; `null` when there is none. */
function readChoice(
  store: KeyValueStore | null | undefined,
  itemId: number,
): { index: number; key: string | null } | null {
  if (!store) return null;
  let raw: string | null;
  try {
    raw = store.getItem(`${AUDIO_TRACK_STORAGE_PREFIX}${itemId}`);
  } catch {
    return null;
  }
  const match = /^(\d+)(?::([\s\S]*))?$/.exec((raw ?? '').trim());
  if (!match) return null;
  const index = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(index) ? { index, key: match[2] ?? null } : null;
}

/** The remembered stream index of one movie, or `null` (default/never chosen). */
export function readAudioIndex(
  store: KeyValueStore | null | undefined,
  itemId: number,
): number | null {
  return readChoice(store, itemId)?.index ?? null;
}

/** The identity (`trackKey`) stored with the index, or `null`. */
export function readAudioKey(
  store: KeyValueStore | null | undefined,
  itemId: number,
): string | null {
  return readChoice(store, itemId)?.key ?? null;
}

/** `null` forgets the choice: the movie starts on the file's default track. */
export function saveAudioIndex(
  store: KeyValueStore | null | undefined,
  itemId: number,
  index: number | null,
  key: string | null = null,
): void {
  if (!store) return;
  const value = key === null ? String(index) : `${index}:${key}`;
  try {
    store.setItem(
      `${AUDIO_TRACK_STORAGE_PREFIX}${itemId}`,
      index === null ? '' : value,
    );
  } catch {
    // A denied or full store only costs the next session its choice.
  }
}
