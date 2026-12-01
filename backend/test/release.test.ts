import { describe, it, expect } from 'vitest';
import { parseRelease } from '../src/release.js';

/** A modern scene name in every field we care about. */
const SCENE = 'Hope.2024.1080p.WEB-DL.DDP5.1.H.264-GROUP';

describe('release parser: scene names', () => {
  it('parses the common WEB-DL name', () => {
    expect(parseRelease(SCENE)).toMatchObject({
      title: 'Hope',
      year: 2024,
      resolution: '1080p',
      source: 'WEB-DL',
      codec: 'H.264',
      audio: 'E-AC3',
      group: 'GROUP',
      raw: SCENE,
    });
  });

  it('parses a 2160p BluRay HEVC 10-bit Atmos name', () => {
    expect(
      parseRelease(
        'The.Matrix.1999.2160p.BluRay.x265.10bit.HDR.TrueHD.7.1.Atmos-FLUX',
      ),
    ).toMatchObject({
      title: 'The Matrix',
      year: 1999,
      resolution: '2160p',
      source: 'BluRay',
      codec: 'H.265',
      bitDepth: 10,
      audio: 'Atmos',
      group: 'FLUX',
    });
  });

  it('parses an HDTV x264 AAC name without a group', () => {
    expect(parseRelease('Old.Movie.2010.720p.HDTV.x264.AAC')).toMatchObject({
      title: 'Old Movie',
      year: 2010,
      resolution: '720p',
      source: 'HDTV',
      codec: 'H.264',
      audio: 'AAC',
      group: undefined,
    });
  });

  it('detects Hi10P as 10-bit H.264', () => {
    const parsed = parseRelease(
      'Anime.Movie.2018.1080p.BluRay.x264.Hi10P.FLAC-GRP',
    );
    expect(parsed.codec).toBe('H.264');
    expect(parsed.bitDepth).toBe(10);
    expect(parsed.group).toBe('GRP');
    expect(parsed.audio).toBeUndefined();
  });

  it('detects explicit 8-bit releases', () => {
    expect(
      parseRelease('Movie.2021.1080p.WEB-DL.DDP5.1.H.264.8bit-GRP').bitDepth,
    ).toBe(8);
  });

  it('parses a BluRay x264 DTS name with a size-free tag list', () => {
    expect(
      parseRelease('Heat.1995.1080p.BluRay.REPACK.PROPER.COMPLETE.x264-GRP'),
    ).toMatchObject({
      title: 'Heat',
      year: 1995,
      source: 'BluRay',
      group: 'GRP',
      repack: true,
      proper: true,
      complete: true,
    });
  });

  it('keeps a year-shaped title and takes the next year as the year', () => {
    expect(parseRelease('1917.2019.1080p.BluRay.x264-GRP')).toMatchObject({
      title: '1917',
      year: 2019,
    });
  });
});

describe('release parser: YTS / Prowlarr naming', () => {
  it('takes the year from a parenthesized token', () => {
    // Prowlarr reports YTS releases as `Blade Runner (1982) [1080p] …`; the
    // bracketed tags are advertising, the year is the only identity signal
    // left (YTS sends ids too, but other indexers do not).
    expect(
      parseRelease('Blade Runner (1982) [1080p] [BluRay] [5.1] [YTS.MX]'),
    ).toMatchObject({ title: 'Blade Runner', year: 1982 });
  });

  it('keeps a numbered sequel title and its own year apart', () => {
    expect(
      parseRelease('Blade Runner 2049 (2017) [1080p] [BluRay] [YTS.MX]'),
    ).toMatchObject({ title: 'Blade Runner', year: 2017 });
  });

  it('parses a foreign-titled release with a parenthesized year', () => {
    expect(
      parseRelease('Burêdo rannâ Burakku auto 2022 (2017) [720p] [YTS.MX]'),
    ).toMatchObject({ year: 2017 });
  });
});

describe('release parser: about Asia-specific naming', () => {
  it('parses a Korean-flagged BluRay DTS release', () => {
    expect(
      parseRelease('Parasite.2019.KOREAN.1080p.BluRay.x264.DTS-HD.MA.5.1-WiKi'),
    ).toMatchObject({
      title: 'Parasite',
      year: 2019,
      resolution: '1080p',
      source: 'BluRay',
      codec: 'H.264',
      audio: 'DTS',
      group: 'WiKi',
    });
  });

  it('parses a KOR-flagged WEBRip release', () => {
    expect(
      parseRelease('Hope.2026.KOR.1080p.WEBRip.AAC2.0.H.264-NTb'),
    ).toMatchObject({
      title: 'Hope',
      year: 2026,
      resolution: '1080p',
      source: 'WEBRip',
      codec: 'H.264',
      audio: 'AAC',
      group: 'NTb',
    });
  });
});

describe('release parser: low quality sources', () => {
  it.each([
    ['New.Movie.2026.HDCAM.x264.AAC-BAD', 'CAM'],
    ['New.Movie.2026.HDTS.x264.AAC-BAD', 'TS'],
    ['New.Movie.2026.HDTC.x264.AAC-BAD', 'TC'],
    ['New.Movie.2026.DVDSCR.XviD-AXT', 'SCR'],
  ])('detects the source of %s', (name, expected) => {
    expect(parseRelease(name).source).toBe(expected);
  });
});

describe('release parser: tolerance', () => {
  it('does not throw on a name without any technical token', () => {
    expect(parseRelease('Unparseable Release')).toMatchObject({
      title: 'Unparseable Release',
      year: undefined,
      resolution: undefined,
      source: undefined,
      codec: undefined,
      audio: undefined,
      group: undefined,
      proper: false,
      repack: false,
      complete: false,
    });
  });

  it('strips a file extension before parsing', () => {
    expect(parseRelease(`${SCENE}.mkv`)).toMatchObject({
      title: 'Hope',
      resolution: '1080p',
      group: 'GROUP',
    });
  });
});
