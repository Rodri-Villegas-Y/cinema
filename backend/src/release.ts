/**
 * Release-name parser for scene / torrent titles.
 *
 * Example: `Hope.2024.1080p.WEB-DL.DDP5.1.H.264-GROUP` becomes title `Hope`,
 * year 2024, 1080p, WEB-DL, H.264, audio E-AC3, group `GROUP`.
 *
 * Parsing is best-effort: indexers return arbitrary strings, so anything we
 * cannot recognise stays `undefined` instead of throwing.
 */

export type Resolution = '2160p' | '1080p' | '720p' | '480p';

export type ReleaseSource =
  | 'WEB-DL'
  | 'WEBRip'
  | 'BluRay'
  | 'BDRip'
  | 'HDTV'
  | 'CAM'
  | 'TS'
  | 'TC'
  | 'SCR';

export type VideoCodec = 'H.264' | 'H.265' | 'AV1';

export type AudioCodec = 'AAC' | 'AC3' | 'E-AC3' | 'DTS' | 'TrueHD' | 'Atmos';

export interface ParsedRelease {
  /** Title part of the release name (before the year or first tech token). */
  title: string;
  year?: number;
  resolution?: Resolution;
  source?: ReleaseSource;
  codec?: VideoCodec;
  /** 10 means Hi10P / 10-bit; absent when the name does not say. */
  bitDepth?: 8 | 10;
  audio?: AudioCodec;
  /** Scene group, i.e. the `-GROUP` suffix. */
  group?: string;
  /**
   * Languages the name claims, normalised to readable labels (`Korean`,
   * `Spanish`, `Multi`…) in the order they appear. Empty when the name says
   * nothing: absence is not "English" (S1).
   */
  languages: string[];
  complete: boolean;
  proper: boolean;
  repack: boolean;
  /** The string that was parsed, unmodified. */
  raw: string;
}

/** Container/archive suffixes that are never part of the release name. */
const FILE_EXTENSION = /\.(mkv|mp4|m4v|avi|mov|wmv|m2ts|webm|torrent|nzb)$/i;

/** `-DL` in WEB-DL, `-Rip` in WEBRip… are not scene groups. */
const NOT_GROUPS = new Set([
  'dl',
  'rip',
  'web',
  'webdl',
  'webrip',
  'hdr',
  'sdr',
  'hd',
  'sd',
  'uhd',
  'hev',
  'hevc',
  'avc',
  'x264',
  'x265',
  'av1',
  'aac',
  'ac3',
  'eac3',
  'dts',
  'truehd',
  'atmos',
  'proper',
  'repack',
  'complete',
  'internal',
  'readnfo',
  'retail',
  'limited',
  'multi',
  'sample',
]);

const YEAR_TOKEN = /^(?:19|20)\d{2}$/;
/**
 * YTS-style names put the year in parentheses (`Blade Runner (1982)`), which
 * is also how Prowlarr reports them. Without this the year — and therefore
 * the sequel/remake filter — would be invisible.
 */
const PAREN_YEAR = /^\(((?:19|20)\d{2})\)$/;

/** Tokens that end the title part of a release name. */
const TECH_TOKEN = new RegExp(
  '^(?:' +
    [
      '2160p',
      '1080[pi]',
      '720p',
      '480p',
      '576p',
      '4k',
      'uhd',
      'web-?dl',
      'web-?rip',
      'web',
      'blu-?ray',
      'bdremux',
      'remux',
      'bdrip',
      'brrip',
      'hdtv',
      'hdcam',
      'camrip',
      'cam',
      'telesync',
      'hdts',
      'telecine',
      'dvdscr',
      'screener',
      'dvdrip',
      'xvid',
      'divx',
      'x264',
      'x265',
      'h\\.?264',
      'h\\.?265',
      'hevc',
      'avc',
      'av1',
      'hi10p',
      '10bit',
      '8bit',
      'aac.*',
      'e-?ac-?3',
      'eac3',
      'ac-?3',
      'dd\\+',
      'ddp.*',
      'dd\\d',
      'dts.*',
      'truehd',
      'atmos',
      'flac',
      'opus',
      'proper',
      'repack',
      'complete',
      'internal',
      'readnfo',
      'limited',
      'unrated',
      'extended',
      'directors',
      'remastered',
      'multi(?:sub)?',
      'dubbed',
      'subbed',
      'korean',
      'kor',
      'hdr.*',
      'sdr',
    ].join('|') +
    ')$',
  'i',
);

/** Dots and underscores are separators; brackets are site advertising. */
function normalize(raw: string): string {
  return raw
    .replace(FILE_EXTENSION, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractGroup(normalized: string): {
  body: string;
  group?: string;
} {
  const match = /-([A-Za-z0-9][A-Za-z0-9@]*)$/.exec(normalized);
  if (!match) return { body: normalized };
  const candidate = match[1];
  const lower = candidate.toLowerCase();
  if (candidate.length < 2) return { body: normalized };
  if (NOT_GROUPS.has(lower)) return { body: normalized };
  if (/^\d+$/.test(candidate)) return { body: normalized };
  const body = normalized.slice(0, match.index).trim();
  if (!body) return { body: normalized };
  return { body, group: candidate };
}

function detectResolution(text: string): Resolution | undefined {
  if (/\b(?:2160p|4k|uhd)\b/i.test(text)) return '2160p';
  if (/\b1080[pi]\b/i.test(text)) return '1080p';
  if (/\b720p\b/i.test(text)) return '720p';
  if (/\b(?:480p|576p)\b/i.test(text)) return '480p';
  return undefined;
}

function detectSource(text: string): ReleaseSource | undefined {
  if (/web-?dl|webdl/i.test(text)) return 'WEB-DL';
  if (/web-?rip/i.test(text)) return 'WEBRip';
  if (/blu-?ray|bdremux|remux/i.test(text)) return 'BluRay';
  if (/bdrip|brrip|bd-?rip/i.test(text)) return 'BDRip';
  if (/hdtv/i.test(text)) return 'HDTV';
  if (/hdcam|camrip|\bcam\b/i.test(text)) return 'CAM';
  if (/telesync|hdts|\bts\b/i.test(text)) return 'TS';
  if (/telecine|hdtc|\btc\b/i.test(text)) return 'TC';
  if (/screener|dvdscr|\bscr\b/i.test(text)) return 'SCR';
  return undefined;
}

function detectCodec(text: string): VideoCodec | undefined {
  if (/x265|h[ .]?265|hevc/i.test(text)) return 'H.265';
  if (/x264|h[ .]?264|\bavc\b/i.test(text)) return 'H.264';
  if (/\bav1\b/i.test(text)) return 'AV1';
  return undefined;
}

function detectBitDepth(text: string): 8 | 10 | undefined {
  // Hi10P is anime slang for H.264 10-bit and is never spelled "10bit".
  if (/hi10p/i.test(text)) return 10;
  if (/\b10[ -]?bits?\b/i.test(text)) return 10;
  if (/\b8[ -]?bits?\b/i.test(text)) return 8;
  return undefined;
}

function detectAudio(text: string): AudioCodec | undefined {
  if (/\batmos\b/i.test(text)) return 'Atmos';
  if (/truehd/i.test(text)) return 'TrueHD';
  if (/\bdts\b|dts-hd|dtsx/i.test(text)) return 'DTS';
  if (/e-?ac-?3|\beac3\b|\bddp\b|\bddp\d|\bdd\+/i.test(text)) return 'E-AC3';
  if (/\bac-?3\b|\bdd\d|\bdd\b/i.test(text)) return 'AC3';
  if (/\baac\b|aac\d/i.test(text)) return 'AAC';
  return undefined;
}

/**
 * Language tags a scene name can carry, keyed by their lowercase token and
 * valued with the label the UI shows (S1).
 *
 * Only tokens, never substrings: `The.English.Patient` must not claim an
 * English audio track — the tag part of the name starts after the tech token
 * (or inside brackets), which is where these are read from.
 *
 * `Multi` and `Dual audio` do not name a language, they describe the track
 * layout; they are kept because they are the tags the user actually sees.
 */
const LANGUAGE_TOKENS: Record<string, string> = {
  multi: 'Multi',
  multisub: 'Multi',
  multiaudio: 'Multi',
  dual: 'Dual audio',
  dualaudio: 'Dual audio',
  korean: 'Korean',
  kor: 'Korean',
  english: 'English',
  eng: 'English',
  spanish: 'Spanish',
  español: 'Spanish',
  espanol: 'Spanish',
  latino: 'Spanish',
  castellano: 'Spanish',
  spa: 'Spanish',
  esp: 'Spanish',
  french: 'French',
  fre: 'French',
  fra: 'French',
  truefrench: 'French',
  vff: 'French',
  german: 'German',
  ger: 'German',
  deu: 'German',
  portuguese: 'Portuguese',
  port: 'Portuguese',
  por: 'Portuguese',
  dublado: 'Portuguese',
  brazilian: 'Portuguese (BR)',
  'pt-br': 'Portuguese (BR)',
  ptbr: 'Portuguese (BR)',
  japanese: 'Japanese',
  jpn: 'Japanese',
  jap: 'Japanese',
  hindi: 'Hindi',
  hin: 'Hindi',
  italian: 'Italian',
  ita: 'Italian',
  russian: 'Russian',
  rus: 'Russian',
  chinese: 'Chinese',
  chi: 'Chinese',
  cht: 'Chinese',
  chs: 'Chinese',
  mandarin: 'Chinese',
  cantonese: 'Chinese',
  turkish: 'Turkish',
  tur: 'Turkish',
  thai: 'Thai',
  tha: 'Thai',
  polish: 'Polish',
  pol: 'Polish',
  dutch: 'Dutch',
  dut: 'Dutch',
  nld: 'Dutch',
  swedish: 'Swedish',
  swe: 'Swedish',
  danish: 'Danish',
  dan: 'Danish',
  norwegian: 'Norwegian',
  nor: 'Norwegian',
  czech: 'Czech',
  cze: 'Czech',
  hungarian: 'Hungarian',
  hun: 'Hungarian',
  arabic: 'Arabic',
  ara: 'Arabic',
  greek: 'Greek',
  gre: 'Greek',
};

/** `[Korean]`, `(VF)`: bracket contents are tag positions, not title ones. */
const BRACKETED_SEGMENT = /\[([^\]]*)\]|\(([^)]*)\)/g;

/**
 * Language labels of one release name (S1).
 *
 * Read from the tag part only — the tokens after the title cut, plus whatever
 * sits inside brackets — and deduplicated, so `KOREAN.KOR` is one language.
 */
function detectLanguages(raw: string, tokens: string[], cut: number): string[] {
  const labels: string[] = [];
  const add = (token: string): void => {
    const label = LANGUAGE_TOKENS[token.toLowerCase()];
    if (label && !labels.includes(label)) labels.push(label);
  };

  for (const token of tokens.slice(cut)) add(token);

  for (const match of raw.matchAll(BRACKETED_SEGMENT)) {
    const segment = match[1] ?? match[2] ?? '';
    for (const token of segment.split(/[^A-Za-z0-9-]+/)) {
      if (token) add(token);
    }
  }

  return labels;
}

/**
 * Release year: a parenthesized year wins (it is the film's year), then the
 * first year-shaped token after the title, then any year-shaped token.
 */
function yearOf(tokens: string[], cut: number): number | undefined {
  for (const token of tokens) {
    const paren = PAREN_YEAR.exec(token);
    if (paren) return Number(paren[1]);
  }
  let index = tokens.findIndex((t, i) => i >= cut && YEAR_TOKEN.test(t));
  if (index === -1) index = tokens.findIndex((t) => YEAR_TOKEN.test(t));
  return index === -1 ? undefined : Number(tokens[index]);
}

/**
 * Parse a release name. Never throws: unrecognised names come back with only
 * `title`, `raw` and the three boolean flags.
 */
export function parseRelease(raw: string): ParsedRelease {
  const source = typeof raw === 'string' ? raw : '';
  const normalized = normalize(source);
  const { body, group } = extractGroup(normalized);

  const tokens = body.split(' ').filter(Boolean);
  let cut = tokens.length;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (
      YEAR_TOKEN.test(token) ||
      PAREN_YEAR.test(token) ||
      TECH_TOKEN.test(token)
    ) {
      // A title can itself be a year ("1917"); look for the real one.
      if (i === 0 && YEAR_TOKEN.test(token)) continue;
      cut = i;
      break;
    }
  }
  const title = tokens.slice(0, cut).join(' ').trim();
  const year = yearOf(tokens, cut);

  return {
    title,
    year,
    resolution: detectResolution(body),
    source: detectSource(body),
    codec: detectCodec(body),
    bitDepth: detectBitDepth(body),
    audio: detectAudio(body),
    group,
    languages: detectLanguages(source, tokens, cut),
    complete: /\bcomplete\b/i.test(body),
    proper: /\bproper\b/i.test(body),
    repack: /\brepack\b/i.test(body),
    raw: source,
  };
}
