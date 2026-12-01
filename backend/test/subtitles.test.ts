import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OFFSET_LIMIT_MS,
  applyOffset,
  clampOffset,
  isPathInside,
  languageLabel,
  resolveLibraryPath,
  srtToVtt,
  toVtt,
} from '../src/subtitles.js';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-subtitles-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

// --- SRT → WebVTT --------------------------------------------------------

describe('srtToVtt', () => {
  it('converts a plain SRT cue to a WebVTT cue', () => {
    const srt = [
      '1',
      '00:00:01,000 --> 00:00:04,000',
      'Hope is a long way from home.',
      '',
    ].join('\n');

    expect(srtToVtt(srt)).toBe(
      [
        'WEBVTT',
        '',
        '00:00:01.000 --> 00:00:04.000',
        'Hope is a long way from home.',
        '',
      ].join('\n'),
    );
  });

  it('handles CRLF line endings, a BOM and comma timestamps together', () => {
    const srt =
      '\uFEFF1\r\n00:00:02,500 --> 00:00:05,250\r\nBuenos días.\r\n\r\n';

    const vtt = srtToVtt(srt);

    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true);
    expect(vtt).toContain('00:00:02.500 --> 00:00:05.250');
    expect(vtt).toContain('Buenos días.');
    // No CRLF and no BOM survives: a WebVTT parser must not see them.
    expect(vtt).not.toContain('\r');
    expect(vtt).not.toContain('\uFEFF');
  });

  it('keeps multi-line cue text and basic tags', () => {
    const srt = [
      '7',
      '00:01:02,030 --> 00:01:04,999',
      '<i>Two lines</i>',
      'and a second one',
      '',
      '8',
      '00:01:05,000 --> 00:01:06,000',
      '<b>Bold</b> and <u>underlined</u>',
      '',
    ].join('\n');

    const vtt = srtToVtt(srt);

    expect(vtt).toContain(
      '00:01:02.030 --> 00:01:04.999\n<i>Two lines</i>\nand a second one',
    );
    expect(vtt).toContain('00:01:05.000 --> 00:01:06.000\n<b>Bold</b>');
    expect(vtt).toContain('<u>underlined</u>');
    // Numeric SRT cue ids are dropped, not carried over as WebVTT ids.
    expect(vtt).not.toMatch(/^7$/m);
    expect(vtt).not.toMatch(/^8$/m);
  });

  it('drops blocks without a timing line instead of corrupting the file', () => {
    const srt = [
      '1',
      '00:00:01,000 --> 00:00:02,000',
      'First',
      '',
      'this block is not a cue',
      '',
      '00:00:03,000 --> 00:00:04,000',
      'Third',
      '',
    ].join('\n');

    const vtt = srtToVtt(srt);

    expect(vtt).toContain('First');
    expect(vtt).toContain('Third');
    expect(vtt).not.toContain('this block is not a cue');
  });

  it('turns empty input into an empty WebVTT document', () => {
    expect(srtToVtt('')).toBe('WEBVTT\n\n');
  });
});

describe('toVtt', () => {
  it('passes an existing WebVTT file through, keeping its header', () => {
    const vtt = [
      'WEBVTT',
      'Kind: captions',
      'Language: es',
      '',
      '00:00:01.000 --> 00:00:02.000',
      'Hola',
      '',
    ].join('\n');

    expect(toVtt(vtt)).toBe(vtt);
  });

  it('normalizes a CRLF WebVTT file and converts SRT when given SRT', () => {
    const crlfVtt = 'WEBVTT\r\n\r\n00:00:01.000 --> 00:00:02.000\r\nHi\r\n';
    const normalized = toVtt(crlfVtt);
    expect(normalized).not.toContain('\r');
    expect(normalized).toContain('00:00:01.000 --> 00:00:02.000');

    const srt = '1\n00:00:01,000 --> 00:00:02,000\nHola\n';
    expect(toVtt(srt)).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola\n');
  });
});

// --- offsets -------------------------------------------------------------

describe('applyOffset', () => {
  const VTT = 'WEBVTT\n\n00:00:05.000 --> 00:00:07.000\nHola\n';

  it('moves every cue later by a positive offset', () => {
    expect(applyOffset(VTT, 500)).toBe(
      'WEBVTT\n\n00:00:05.500 --> 00:00:07.500\nHola\n',
    );
  });

  it('moves every cue earlier by a negative offset', () => {
    expect(applyOffset(VTT, -1500)).toBe(
      'WEBVTT\n\n00:00:03.500 --> 00:00:05.500\nHola\n',
    );
  });

  it('clamps a cue that would start before zero at zero', () => {
    const vtt = 'WEBVTT\n\n00:00:00.500 --> 00:00:02.000\nHola\n';
    expect(applyOffset(vtt, -1000)).toBe(
      'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHola\n',
    );
  });

  it('drops cues that fall fully before zero and keeps the rest', () => {
    const vtt = [
      'WEBVTT',
      '',
      '00:00:00.000 --> 00:00:00.500',
      'gone',
      '',
      '00:00:01.000 --> 00:00:03.000',
      'kept',
      '',
    ].join('\n');

    const shifted = applyOffset(vtt, -1000);

    expect(shifted).not.toContain('gone');
    expect(shifted).toContain('00:00:00.000 --> 00:00:02.000\nkept');
    expect(shifted.startsWith('WEBVTT\n\n')).toBe(true);
  });

  it('applies one offset to every cue and keeps the header', () => {
    const vtt = [
      'WEBVTT',
      'Language: ko',
      '',
      '00:00:01.000 --> 00:00:02.000',
      'one',
      '',
      '00:00:03.000 --> 00:00:04.000',
      'two',
      '',
    ].join('\n');

    const shifted = applyOffset(vtt, 2000);

    expect(shifted).toContain('Language: ko');
    expect(shifted).toContain('00:00:03.000 --> 00:00:04.000\none');
    expect(shifted).toContain('00:00:05.000 --> 00:00:06.000\ntwo');
  });

  it('is a no-op for a zero offset', () => {
    expect(applyOffset(VTT, 0)).toBe(VTT);
  });
});

describe('clampOffset', () => {
  it('clamps to ±600000 ms and rounds to whole milliseconds', () => {
    expect(clampOffset(500)).toBe(500);
    expect(clampOffset(-500.4)).toBe(-500);
    expect(clampOffset(10_000_000)).toBe(OFFSET_LIMIT_MS);
    expect(clampOffset(-10_000_000)).toBe(-OFFSET_LIMIT_MS);
    expect(clampOffset(Number.NaN)).toBe(0);
  });
});

// --- language labels -----------------------------------------------------

describe('languageLabel', () => {
  it('names the languages the pipeline targets', () => {
    expect(languageLabel('es')).toBe('Español');
    expect(languageLabel('en')).toBe('English');
    expect(languageLabel('ko')).toBe('한국어');
    expect(languageLabel('und')).toBe('Unknown');
  });

  it('accepts a regional tag and an unknown code', () => {
    expect(languageLabel('es-MX')).toBe('Español');
    expect(languageLabel('ES')).toBe('Español');
    expect(languageLabel('xx')).toBe('XX');
    expect(languageLabel('')).toBe('Unknown');
  });
});

// --- path guard ----------------------------------------------------------

describe('isPathInside', () => {
  it('accepts a child and rejects a sibling, a parent and the root itself', () => {
    const root = path.resolve('/library');
    expect(isPathInside(root, path.join(root, 'media', 'a.srt'))).toBe(true);
    expect(isPathInside(root, path.resolve('/library-other/a.srt'))).toBe(
      false,
    );
    expect(isPathInside(root, path.resolve('/etc/passwd'))).toBe(false);
    expect(isPathInside(root, path.join(root, '..', 'a.srt'))).toBe(false);
    expect(isPathInside(root, root)).toBe(false);
  });
});

describe('resolveLibraryPath', () => {
  it('resolves a file inside the library root', () => {
    const root = path.join(tmp, 'library');
    const file = path.join(root, 'media', 'movies', 'Hope (2026)', 'es.srt');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'WEBVTT\n');

    expect(resolveLibraryPath(root, file)).toBe(fs.realpathSync(file));
  });

  it('refuses a traversal that leaves the library root', () => {
    const root = path.join(tmp, 'library');
    fs.mkdirSync(root, { recursive: true });
    const outside = path.join(tmp, 'secret.srt');
    fs.writeFileSync(outside, 'WEBVTT\n');

    expect(resolveLibraryPath(root, outside)).toBeNull();
    expect(
      resolveLibraryPath(root, path.join(root, '..', 'secret.srt')),
    ).toBeNull();
    expect(resolveLibraryPath(root, '')).toBeNull();
  });

  it('accepts a file that does not exist yet but stays inside the root', () => {
    const root = path.join(tmp, 'library');
    fs.mkdirSync(root, { recursive: true });
    expect(
      resolveLibraryPath(root, path.join(root, 'media', 'missing.srt')),
    ).toBe(path.join(root, 'media', 'missing.srt'));
  });

  const canSymlink = (() => {
    try {
      fs.symlinkSync(tmp, path.join(tmp, 'link'));
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!canSymlink)('refuses a symlink that escapes the root', () => {
    const root = path.join(tmp, 'library');
    const outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'evil.srt'), 'WEBVTT\n');
    const link = path.join(root, 'escape.srt');
    fs.symlinkSync(path.join(outsideDir, 'evil.srt'), link);

    expect(resolveLibraryPath(root, link)).toBeNull();
  });
});
