import { describe, it, expect } from 'vitest';
import { classifyFiles } from '../src/safety.js';

const GB = 1024 ** 3;

function file(name: string, size: number) {
  return { name, size };
}

const MOVIE = file('Movie.2024.1080p.WEB-DL.H.264-GROUP.mkv', 4 * GB);

describe('classifyFiles', () => {
  it('accepts a release whose largest file is a playable video', () => {
    const result = classifyFiles([
      file('Movie.2024.1080p.WEB-DL.H.264-GROUP.nfo', 2048),
      MOVIE,
      file('Movie.2024.1080p.WEB-DL.H.264-GROUP.srt', 40 * 1024),
    ]);
    expect(result).toEqual({ ok: true, mainVideo: MOVIE });
  });

  it('rejects a release with no video file at all', () => {
    const result = classifyFiles([file('readme.nfo', 512)]);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('no-video');
    expect(result.mainVideo).toBeUndefined();
  });

  it('rejects an empty file list as no-video', () => {
    const result = classifyFiles([]);
    expect(result).toMatchObject({ ok: false, reason: 'no-video' });
  });

  it('rejects an archive-only payload (password-fake heuristic)', () => {
    for (const archive of [
      'Movie.2024.rar',
      'Movie.2024.zip',
      'Movie.2024.7z',
      'Movie.2024.mkv.001',
    ]) {
      const result = classifyFiles([file(archive, 6 * GB)]);
      expect(result.ok, archive).toBe(false);
      expect(result.reason, archive).toBe('archive-only');
    }
  });

  it('accepts a playable video next to an archive', () => {
    const result = classifyFiles([
      MOVIE,
      file('Subs.2024.rar', 2 * 1024 * 1024),
    ]);
    expect(result).toMatchObject({ ok: true, mainVideo: MOVIE });
  });

  it('rejects a release that ships any executable', () => {
    const executables = [
      '.exe',
      '.lnk',
      '.bat',
      '.cmd',
      '.scr',
      '.pif',
      '.msi',
      '.vbs',
      '.ps1',
      '.com',
    ];
    for (const ext of executables) {
      const result = classifyFiles([MOVIE, file(`setup${ext}`, 1024)]);
      expect(result.ok, ext).toBe(false);
      expect(result.reason, ext).toBe('executable');
      expect(result.mainVideo, ext).toBeUndefined();
    }
  });

  it('checks executables before the archive/video rules', () => {
    const result = classifyFiles([
      file('Movie.2024.rar', 6 * GB),
      file('install.exe', 1024),
    ]);
    expect(result).toMatchObject({ ok: false, reason: 'executable' });
  });

  it('picks the largest video as the main video', () => {
    const small = file('sample.mkv', 30 * 1024 * 1024);
    const big = file('Movie.2024.2160p.mkv', 12 * GB);
    const medium = file('Movie.2024.1080p.mp4', 4 * GB);
    const result = classifyFiles([small, medium, big]);
    expect(result.ok).toBe(true);
    expect(result.mainVideo).toEqual(big);
  });

  it('recognises every playable container, case-insensitively', () => {
    for (const ext of [
      'MKV',
      'mp4',
      'AVI',
      'mov',
      'webm',
      'm2ts',
      'ts',
      'mpeg',
      'mpg',
      'wmv',
    ]) {
      const result = classifyFiles([file(`Movie.2024.${ext}`, GB)]);
      expect(result.ok, ext).toBe(true);
    }
  });

  it('does not mistake a double extension for a video', () => {
    // `Movie.mkv.exe` is an executable, not an MKV.
    const result = classifyFiles([file('Movie.mkv.exe', GB)]);
    expect(result).toMatchObject({ ok: false, reason: 'executable' });
  });
});
