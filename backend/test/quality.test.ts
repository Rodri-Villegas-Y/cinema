import { describe, it, expect } from 'vitest';
import { parseRelease } from '../src/release.js';
import {
  isRejected,
  pickRelease,
  rejectionReason,
  qualityLabel,
  score,
  type ScoreableRelease,
} from '../src/quality.js';

const GB = 1024 ** 3;

function candidate(
  title: string,
  sizeGb: number,
  seeders: number,
): ScoreableRelease {
  return {
    release: parseRelease(title),
    size: Math.round(sizeGb * GB),
    seeders,
  };
}

describe('always-reject rules', () => {
  it('rejects cams and other fake sources', () => {
    for (const name of [
      'Hope.2026.HDCAM.x264.AAC-BAD',
      'Hope.2026.HDTS.x264.AAC-BAD',
      'Hope.2026.HDTC.x264.AAC-BAD',
      'Hope.2026.DVDSCR.XviD-AXT',
    ]) {
      expect(isRejected(parseRelease(name)), name).toBe(true);
    }
  });

  it('rejects H.264 10-bit (Hi10P) but keeps H.265 10-bit', () => {
    expect(
      isRejected(parseRelease('Anime.2019.1080p.BluRay.x264.Hi10P.FLAC-GRP')),
    ).toBe(true);
    expect(
      isRejected(parseRelease('Hope.2024.1080p.WEB-DL.HEVC.10bit.DDP5.1-GRP')),
    ).toBe(false);
  });

  it('never picks a rejected release, whatever the profile', () => {
    const cam = candidate('Hope.2026.HDCAM.x264.AAC-BAD', 1, 90);
    for (const profile of ['auto', 'max', 'minimal', 'manual'] as const) {
      expect(pickRelease([cam], profile)).toBeNull();
      expect(score(cam, profile)).toBe(Number.NEGATIVE_INFINITY);
    }
  });
});

describe('auto profile', () => {
  it('prefers 1080p WEB-DL over 1080p BluRay and 720p WEB-DL', () => {
    const webDl1080 = candidate('Hope.2024.1080p.WEB-DL.H.264.AAC-GRP', 4, 30);
    const bluRay1080 = candidate('Hope.2024.1080p.BluRay.x264.DTS-GRP', 6, 40);
    const webDl720 = candidate('Hope.2024.720p.WEB-DL.x264.AAC-NTb', 2, 50);

    expect(pickRelease([bluRay1080, webDl720, webDl1080], 'auto')).toBe(
      webDl1080,
    );
  });

  it('penalizes HEVC when the host has no hardware transcoder', () => {
    const hevc = candidate('Hope.2024.1080p.WEB-DL.HEVC.AAC-GRP', 4, 40);
    const h264 = candidate('Hope.2024.1080p.WEB-Rip.x264.AAC-NTb', 4, 20);

    expect(pickRelease([hevc, h264], 'auto', { preferH264: false })).toBe(hevc);
    expect(pickRelease([hevc, h264], 'auto', { preferH264: true })).toBe(h264);
  });

  it('penalizes a release over the size cap for its resolution', () => {
    const huge = candidate('Hope.2024.1080p.WEB-DL.x264.AAC-GRP', 30, 40);
    const capped = candidate('Hope.2024.1080p.WEB-DL.x264.AAC-NTb', 4, 40);

    expect(pickRelease([huge, capped], 'auto')).toBe(capped);
  });

  it('heavily penalizes a release nobody seeds', () => {
    const dead = candidate('Hope.2024.1080p.WEB-DL.x264.AAC-GRP', 4, 0);
    const healthy = candidate('Hope.2024.1080p.WEB-DL.x264.AAC-NTb', 7, 20);

    expect(pickRelease([dead, healthy], 'auto')).toBe(healthy);
  });

  it('breaks ties on seeders', () => {
    const few = candidate('Hope.2024.1080p.WEB-DL.x264.AAC-GRP', 4, 2);
    const many = candidate('Hope.2024.1080p.WEB-DL.x264.AAC-NTb', 4, 40);

    expect(pickRelease([few, many], 'auto')).toBe(many);
  });
});

describe('other profiles', () => {
  const releases = () => [
    candidate('Hope.2024.2160p.BluRay.x265.TrueHD.Atmos-GRP', 12, 50),
    candidate('Hope.2024.1080p.WEB-DL.x264.AAC-NTb', 4, 50),
    candidate('Hope.2024.720p.WEB-DL.x264.AAC-WiKi', 1.5, 30),
  ];

  it('max takes the biggest resolution regardless of codec and size', () => {
    expect(pickRelease(releases(), 'max')?.release.resolution).toBe('2160p');
  });

  it('minimal takes the smallest healthy release', () => {
    expect(pickRelease(releases(), 'minimal')?.release.resolution).toBe('720p');
  });

  it('minimal skips the smallest release when it is unseeded', () => {
    const dead = candidate('Hope.2024.480p.WEB-DL.x264.AAC-GRP', 1, 0);
    const healthy = candidate('Hope.2024.1080p.WEB-DL.x264.AAC-NTb', 4, 50);

    expect(pickRelease([dead, healthy], 'minimal')).toBe(healthy);
  });

  it('manual ranks the candidate list like auto', () => {
    const list = releases();
    expect(pickRelease(list, 'manual')).toBe(pickRelease(list, 'auto'));
  });
});

describe('quality label', () => {
  it('summarizes resolution, source and codec', () => {
    expect(
      qualityLabel(parseRelease('Hope.2024.1080p.WEB-DL.x264.AAC-GRP')),
    ).toBe('1080p WEB-DL H.264');
  });
});

describe('rejection reasons (S1)', () => {
  it('names why the always-reject rules drop a release', () => {
    expect(rejectionReason(parseRelease('Hope.2026.HDCAM.x264.AAC-BAD'))).toBe(
      'CAM release',
    );
    expect(rejectionReason(parseRelease('Hope.2026.HDTS.x264.AAC-BAD'))).toBe(
      'Telesync release',
    );
    expect(rejectionReason(parseRelease('Hope.2026.HDTC.x264.AAC-BAD'))).toBe(
      'Telecine release',
    );
    expect(rejectionReason(parseRelease('Hope.2026.DVDSCR.XviD-AXT'))).toBe(
      'Screener release',
    );
    expect(
      rejectionReason(parseRelease('Anime.2019.1080p.BluRay.x264.Hi10P-GRP')),
    ).toBe('H.264 10-bit is not playable');
  });

  it('has no reason for a release the profiles accept', () => {
    expect(
      rejectionReason(parseRelease('Hope.2024.1080p.WEB-DL.H.264-GRP')),
    ).toBeNull();
    expect(isRejected(parseRelease('Hope.2024.1080p.WEB-DL.H.264-GRP'))).toBe(
      false,
    );
  });
});
