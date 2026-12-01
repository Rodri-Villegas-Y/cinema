/**
 * Subtitle files: SRT → WebVTT conversion, cue offsets, language labels and
 * the path guard that keeps the backend from ever serving a file outside
 * `LIBRARY_DIR`.
 *
 * Everything in this module is pure or takes its filesystem access as an
 * argument, so the conversion table is testable without a temporary file.
 * Timestamps are handled as integer milliseconds — no date maths, no drift.
 */

import fs from 'node:fs';
import path from 'node:path';

/** The contract's clamp for a stored cue offset: ±10 minutes. */
export const OFFSET_LIMIT_MS = 600_000;

const BOM = '\uFEFF';

/** Timestamp inside a cue line, with either SRT (`,`) or VTT (`.`) ms. */
const TIMESTAMP = /(\d+(?::\d{1,2}){1,2})[.,](\d{1,3})/g;

/** Latin-script names for the languages the pipeline targets, plus native
 * names where the Latin one is not what a viewer recognizes. */
const LANGUAGE_LABELS: Record<string, string> = {
  es: 'Español',
  en: 'English',
  ko: '한국어',
  ja: '日本語',
  zh: '中文',
  ru: 'Русский',
  ar: 'العربية',
  hi: 'हिन्दी',
  fr: 'Français',
  de: 'Deutsch',
  it: 'Italiano',
  pt: 'Português',
  und: 'Unknown',
};

/** Strip the BOM and collapse CRLF/CR to LF. */
function normalizeText(text: string): string {
  const withoutBom = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  return withoutBom.replace(/\r\n?/g, '\n');
}

/** `HH:MM:SS.mmm`, the only timestamp shape WebVTT accepts. */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(millis, 3)}`;
}

/** Milliseconds since the cue timeline started, or `null` when unparsable. */
export function parseTimestamp(text: string): number | null {
  TIMESTAMP.lastIndex = 0;
  const match = TIMESTAMP.exec(text.trim());
  if (!match) return null;
  const parts = match[1].split(':').map(Number);
  const fraction = Number(match[2].padEnd(3, '0'));
  const [hours, minutes, seconds] =
    parts.length === 3 ? parts : [0, parts[0], parts[1]];
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + fraction;
}

/** A cue line split into its two timestamps and any trailing VTT settings. */
function parseTimingLine(
  line: string,
): { start: number; end: number; settings: string } | null {
  TIMESTAMP.lastIndex = 0;
  const first = TIMESTAMP.exec(line);
  if (!first) return null;
  const second = TIMESTAMP.exec(line);
  if (!second) return null;
  const start = parseTimestamp(first[0]);
  const end = parseTimestamp(second[0]);
  if (start === null || end === null) return null;
  const settings = line.slice(second.index + second[0].length).trim();
  return { start, end, settings };
}

function timingLine(start: number, end: number, settings: string): string {
  const base = `${formatTimestamp(start)} --> ${formatTimestamp(end)}`;
  return settings ? `${base} ${settings}` : base;
}

/** Blocks separated by a blank line, trailing whitespace removed per line. */
function blocks(text: string): string[][] {
  return text
    .split(/\n[ \t]*\n/)
    .map((block) =>
      block.split('\n').map((line) => line.replace(/[ \t]+$/, '')),
    );
}

/** Drop leading/trailing empty lines of a cue body. */
function trimEmpty(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === '') start += 1;
  while (end > start && lines[end - 1].trim() === '') end -= 1;
  return lines.slice(start, end);
}

/**
 * SRT → WebVTT. Numeric cue ids are dropped, comma milliseconds become dots,
 * CRLF/BOM are normalized and the cue text (including `<i>`/`<b>`/`<u>` and
 * multi-line cues) is kept verbatim.
 */
export function srtToVtt(text: string): string {
  const cues: string[] = [];
  for (const lines of blocks(normalizeText(text))) {
    const index = lines.findIndex((line) => line.includes('-->'));
    if (index === -1) continue;
    const timing = parseTimingLine(lines[index]);
    if (!timing) continue;
    const body = trimEmpty(lines.slice(index + 1));
    if (body.length === 0) continue;
    cues.push(
      [timingLine(timing.start, timing.end, timing.settings), ...body].join(
        '\n',
      ),
    );
  }
  if (cues.length === 0) return 'WEBVTT\n\n';
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

/** An already-WebVTT document passes through; anything else is SRT. */
export function toVtt(text: string): string {
  const normalized = normalizeText(text);
  if (/^WEBVTT(\s|$)/.test(normalized)) {
    return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
  }
  return srtToVtt(normalized);
}

/**
 * Shift every cue by `offsetMs`, clamp cue starts at 0 and drop the cues that
 * end before 0 (a negative offset can push a whole cue off the timeline).
 */
export function applyOffset(vtt: string, offsetMs: number): string {
  if (offsetMs === 0) return vtt;

  const allBlocks = blocks(normalizeText(vtt));
  const header = allBlocks[0] ?? ['WEBVTT'];
  const cues: string[] = [];
  for (const lines of allBlocks.slice(1)) {
    const index = lines.findIndex((line) => line.includes('-->'));
    if (index === -1) continue;
    const timing = parseTimingLine(lines[index]);
    if (!timing) continue;
    const end = Math.max(0, timing.end + offsetMs);
    if (end <= 0) continue;
    const start = Math.min(Math.max(0, timing.start + offsetMs), end);
    cues.push(
      [
        timingLine(start, end, timing.settings),
        ...trimEmpty(lines.slice(index + 1)),
      ].join('\n'),
    );
  }

  const head = header.join('\n').trimEnd();
  if (cues.length === 0) return `${head}\n\n`;
  return `${head}\n\n${cues.join('\n\n')}\n`;
}

/** Whole milliseconds inside the contract's clamp. */
export function clampOffset(offsetMs: number): number {
  if (!Number.isFinite(offsetMs)) return 0;
  const rounded = Math.round(offsetMs);
  return Math.min(Math.max(rounded, -OFFSET_LIMIT_MS), OFFSET_LIMIT_MS);
}

/**
 * Label a track for the TV menu. The language's own name is what a viewer
 * recognizes in a list (`한국어`, not "Korean"); an unknown code is shown
 * upper-cased rather than hidden.
 */
export function languageLabel(code: string): string {
  const key = code.trim().toLowerCase();
  if (!key) return 'Unknown';
  const base = key.split(/[-_]/)[0];
  return LANGUAGE_LABELS[key] ?? LANGUAGE_LABELS[base] ?? base.toUpperCase();
}

/** True when `target` is strictly inside `root` (never the root itself). */
export function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  );
}

/**
 * Absolute path of a subtitle file, or `null` when it is not safely inside
 * the media root. The lexical check rejects `..` traversal; the realpath
 * check rejects a symlink inside the library that points outside it (a
 * missing file falls back to the lexical answer, so a not-yet-created sidecar
 * is still acceptable).
 */
export function resolveLibraryPath(
  root: string,
  target: string,
  realpath: (file: string) => string = fs.realpathSync,
): string | null {
  if (!root || !target) return null;
  const rootAbs = path.resolve(root);
  const targetAbs = path.resolve(target);
  if (!isPathInside(rootAbs, targetAbs)) return null;
  try {
    const rootReal = realpath(rootAbs);
    const targetReal = realpath(targetAbs);
    return isPathInside(rootReal, targetReal) ? targetReal : null;
  } catch {
    return targetAbs;
  }
}
