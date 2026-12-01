/**
 * WebVTT parsing and cue lookup for the player's own overlay (T10f).
 *
 * The player no longer hands its cues to a `<track>` element: the browser's
 * cue timing follows the *media* timeline, which hls.js re-bases after a seek
 * (L32). So we parse the fetched WebVTT (the backend's own output, offset
 * already applied) and choose the cue for the file time ourselves.
 *
 * Pure: no DOM, table-tested in `test/vtt.test.ts`.
 */

/** One subtitle cue, in seconds of the subtitle file's own timeline. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** `hh:mm:ss.mmm`, `mm:ss.mmm`; VTT also allows a comma for SRT-ish input. */
const TIMESTAMP = /^(?:(\d+):)?(\d+):(\d{2})[.,](\d{1,3})$/;

/** Milliseconds of one timestamp, or `null` when it is not one. */
function parseTimestamp(value: string): number | null {
  const match = TIMESTAMP.exec(value.trim());
  if (!match) return null;
  const hours = match[1] === undefined ? 0 : Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number(match[4].padEnd(3, '0'));
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

/** Trim the empty lines around a cue body but keep everything inside it. */
function trimEmpty(lines: readonly string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === '') start += 1;
  while (end > start && lines[end - 1].trim() === '') end -= 1;
  return lines.slice(start, end);
}

/**
 * Every cue of a WebVTT document, sorted by start.
 *
 * Tolerated: a BOM, CRLF, cue ids, settings after either timestamp, `mm:ss.mmm`
 * timestamps, and the `WEBVTT`/`NOTE`/`STYLE`/`REGION` blocks and anything else
 * without a `-->` line, which are skipped. Cue text is kept verbatim (markup
 * and all) — `lib/cues.ts` decides what may be drawn.
 */
export function parseVtt(text: string | null | undefined): Cue[] {
  if (typeof text !== 'string') return [];

  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  const cues: Cue[] = [];
  for (const block of normalized.split(/\n[ \t]*\n/)) {
    const lines = block.split('\n').map((line) => line.replace(/[ \t]+$/, ''));
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex === -1) continue;

    const [left, right = ''] = lines[timingIndex].split('-->');
    const start = parseTimestamp(left);
    const end = parseTimestamp(right.trim().split(/[ \t]+/)[0] ?? '');
    if (start === null || end === null) continue;

    const body = trimEmpty(lines.slice(timingIndex + 1));
    if (body.length === 0) continue;

    cues.push({ start: start / 1000, end: end / 1000, text: body.join('\n') });
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return cues;
}

/**
 * Highest `end` up to each index, so a backwards walk over overlapping cues can
 * stop as soon as nothing older can still be active.
 */
const maxEndCache = new WeakMap<readonly Cue[], number[]>();

function maxEnds(cues: readonly Cue[]): number[] {
  const cached = maxEndCache.get(cues);
  if (cached) return cached;
  const ends: number[] = new Array<number>(cues.length);
  let max = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < cues.length; index += 1) {
    if (cues[index].end > max) max = cues[index].end;
    ends[index] = max;
  }
  maxEndCache.set(cues, ends);
  return ends;
}

/**
 * The cues active at `fileTime`: every cue with `start <= fileTime < end`, in
 * time order. `cues` must be sorted by start (`parseVtt` does that) and is
 * treated as immutable — that is what the prefix-max cache assumes.
 */
export function activeCuesAt(cues: readonly Cue[], fileTime: number): Cue[] {
  if (cues.length === 0 || !Number.isFinite(fileTime)) return [];

  // First index whose start is past `fileTime`.
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cues[middle].start <= fileTime) low = middle + 1;
    else high = middle;
  }

  const ends = maxEnds(cues);
  const active: Cue[] = [];
  for (let index = low - 1; index >= 0 && ends[index] > fileTime; index -= 1) {
    const cue = cues[index];
    if (cue.end > fileTime) active.push(cue);
  }
  return active.reverse();
}

/**
 * A comparable fingerprint of a cue set: the player repaints only when the
 * active cues actually changed, not on every animation frame.
 */
export function cueSignature(cues: readonly Cue[]): string {
  return cues
    .map((cue) => `${cue.start}-${cue.end}-${cue.text}`)
    .join('\u0001');
}
