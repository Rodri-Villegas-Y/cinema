import { describe, it, expect } from 'vitest';
import { parseRelease } from '../src/release.js';
import { isBetterRelease, releaseOrder } from '../src/quality.js';
import { currentReleaseOf, pickUpgrade, sameInfoHash } from '../src/upgrade.js';
import { score } from '../src/quality.js';
import type { IndexerCandidate } from '../src/indexer.js';
import type { LibraryItem } from '../src/library.js';

const GB = 1024 ** 3;

function candidate(
  title: string,
  infoHash: string,
  found: 'id' | 'text' = 'text',
): IndexerCandidate {
  const release = parseRelease(title);
  return {
    found,
    title,
    size: 4 * GB,
    seeders: 20,
    leechers: 0,
    protocol: 'torrent',
    downloadUrl: `https://prowlarr.test/dl/${infoHash}`,
    magnetUrl: null,
    infoHash,
    indexer: 'TestIndexer',
    release,
    score: score({ release, size: 4 * GB, seeders: 20 }, 'auto'),
  };
}

/** Only the fields the upgrade rules read; the rest is never touched. */
function item(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 1,
    tmdbId: 603,
    imdbId: 'tt0133093',
    title: 'The Matrix',
    year: 1999,
    selectedTitle: 'The.Matrix.1999.720p.WEB-DL.x264.AAC-GRP',
    selectedQuality: '720p WEB-DL H.264',
    selectedInfoHash: 'old-hash',
    qualityProfile: 'auto',
    ...overrides,
  } as LibraryItem;
}

describe('release order (S8)', () => {
  it('ranks the resolution first and an unknown one below everything', () => {
    const order = (title: string) => releaseOrder(parseRelease(title), 'auto');

    expect(order('X.2020.2160p.WEB-DL.H.264').resolution).toBeGreaterThan(
      order('X.2020.1080p.WEB-DL.H.264').resolution,
    );
    expect(order('X.2020.1080p.WEB-DL.H.264').resolution).toBeGreaterThan(
      order('X.2020.720p.WEB-DL.H.264').resolution,
    );
    expect(order('X.2020.720p.WEB-DL.H.264').resolution).toBeGreaterThan(
      order('X.2020.480p.WEB-DL.H.264').resolution,
    );
    expect(order('X.2020.480p.WEB-DL.H.264').resolution).toBeGreaterThan(
      order('X.2020.WEB-DL.H.264').resolution,
    );
  });

  it('orders the source the way the profile does', () => {
    const auto = (title: string) => releaseOrder(parseRelease(title), 'auto');
    const max = (title: string) => releaseOrder(parseRelease(title), 'max');
    const minimal = (title: string) =>
      releaseOrder(parseRelease(title), 'minimal');

    // Auto prefers a clean WEB-DL; Max takes the disc source.
    expect(auto('X.2020.1080p.WEB-DL.H.264').source).toBeGreaterThan(
      auto('X.2020.1080p.BluRay.H.264').source,
    );
    expect(max('X.2020.1080p.BluRay.H.264').source).toBeGreaterThan(
      max('X.2020.1080p.WEB-DL.H.264').source,
    );
    // Minimal is a size policy: the source is not an ordering of its own.
    expect(minimal('X.2020.1080p.BluRay.H.264').source).toBe(
      minimal('X.2020.1080p.WEBRip.H.264').source,
    );
  });

  it('prefers H.264 when there is no hardware transcoder', () => {
    const h264 = releaseOrder(parseRelease('X.2020.1080p.WEB-DL.H.264'), 'auto', {
      preferH264: true,
    });
    const hevc = releaseOrder(parseRelease('X.2020.1080p.WEB-DL.H.265'), 'auto', {
      preferH264: true,
    });
    expect(h264.codec).toBeGreaterThan(hevc.codec);

    // With hardware transcoding HEVC is no longer a penalty for Auto.
    const gpuHevc = releaseOrder(parseRelease('X.2020.1080p.WEB-DL.H.265'), 'auto', {
      preferH264: false,
    });
    expect(gpuHevc.codec).toBeGreaterThan(0);
  });
});

describe('isBetterRelease (S8)', () => {
  const current = parseRelease('The.Matrix.1999.1080p.WEBRip.H.264-GRP');

  it('counts a higher resolution as better whatever the source', () => {
    expect(
      isBetterRelease(
        parseRelease('The.Matrix.1999.2160p.HDTV.H.265-GRP'),
        parseRelease('The.Matrix.1999.1080p.WEB-DL.H.264-GRP'),
        'auto',
      ),
    ).toBe(true);
    expect(
      isBetterRelease(
        parseRelease('The.Matrix.1999.720p.WEB-DL.H.264-GRP'),
        current,
        'auto',
      ),
    ).toBe(false);
  });

  it('breaks a resolution tie with the profile source order', () => {
    expect(
      isBetterRelease(
        parseRelease('The.Matrix.1999.1080p.WEB-DL.H.264-GRP'),
        current,
        'auto',
      ),
    ).toBe(true);
    // Already the best source of the profile: nothing strictly better.
    expect(
      isBetterRelease(
        parseRelease('The.Matrix.1999.1080p.WEB-DL.H.264-OTHER'),
        parseRelease('The.Matrix.1999.1080p.WEB-DL.H.264-GRP'),
        'auto',
      ),
    ).toBe(false);
  });

  it('never calls the same release better', () => {
    expect(isBetterRelease(current, current, 'auto')).toBe(false);
  });

  it('lets Minimal upgrade only the resolution', () => {
    expect(
      isBetterRelease(
        parseRelease('The.Matrix.1999.1080p.HDTV.H.265-GRP'),
        current,
        'minimal',
      ),
    ).toBe(false);
    expect(
      isBetterRelease(
        parseRelease('The.Matrix.1999.2160p.HDTV.H.265-GRP'),
        current,
        'minimal',
      ),
    ).toBe(true);
  });

  it('treats an unknown current release as the lowest possible', () => {
    expect(
      isBetterRelease(
        parseRelease('The.Matrix.1999.480p.WEBRip.H.264-GRP'),
        null,
        'auto',
      ),
    ).toBe(true);
  });
});

describe('currentReleaseOf (S8)', () => {
  it('parses the release the item was downloaded from', () => {
    const parsed = currentReleaseOf(item());
    expect(parsed).toMatchObject({
      resolution: '720p',
      source: 'WEB-DL',
      codec: 'H.264',
    });
  });

  it('falls back to the stored quality label and tolerates an empty item', () => {
    expect(
      currentReleaseOf(item({ selectedTitle: null, selectedQuality: '1080p WEB-DL H.264' })),
    ).toMatchObject({ resolution: '1080p', source: 'WEB-DL' });
    expect(
      currentReleaseOf(item({ selectedTitle: null, selectedQuality: null })),
    ).toBeNull();
  });
});

describe('pickUpgrade (S8)', () => {
  it('picks the best release that is strictly better than the current one', () => {
    const picked = pickUpgrade(
      [
        candidate('The.Matrix.1999.720p.WEB-DL.H.264-GRP', 'same-res'),
        candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GRP', 'better'),
        candidate('The.Matrix.1999.1080p.WEBRip.H.264-GRP', 'worse'),
      ],
      item(),
      'auto',
      { preferH264: true },
    );

    expect(picked?.infoHash).toBe('better');
  });

  it('returns null when nothing beats the current release', () => {
    expect(
      pickUpgrade(
        [
          candidate('The.Matrix.1999.720p.WEB-DL.H.264-GRP', 'same'),
          candidate('The.Matrix.1999.480p.WEB-DL.H.264-GRP', 'worse'),
        ],
        item(),
        'auto',
      ),
    ).toBeNull();
  });

  it('never picks the release the item already has, whatever the hash case', () => {
    const picked = pickUpgrade(
      [candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GRP', 'OLD-HASH')],
      item(),
      'auto',
    );

    expect(picked).toBeNull();
    expect(sameInfoHash('ABCdef', 'abcDEF')).toBe(true);
    expect(sameInfoHash('abc', null)).toBe(false);
  });

  it('never picks the release the item already has', () => {
    const picked = pickUpgrade(
      [
        candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GRP', 'old-hash'),
        candidate('The.Matrix.1999.720p.WEB-DL.H.264-GRP', 'other'),
      ],
      item(),
      'auto',
    );

    expect(picked).toBeNull();
  });

  it('prefers an id-found release over a better-scoring text-only one (L6)', () => {
    const byId = candidate(
      'The.Matrix.1999.1080p.BluRay.H.264-GRP',
      'by-id',
      'id',
    );
    const textOnly = candidate(
      'The.Matrix.1999.1080p.WEB-DL.H.264-GRP',
      'text-only',
      'text',
    );

    // Auto ranks WEB-DL above BluRay, so the text-only name scores higher...
    expect(textOnly.score).toBeGreaterThan(byId.score);
    // ...and the upgrade still takes what the id indexers found.
    expect(pickUpgrade([textOnly, byId], item(), 'auto')?.infoHash).toBe(
      'by-id',
    );
  });

  it('still takes a text-only release when no better id-found one exists (L6)', () => {
    const idOnly720 = candidate(
      'The.Matrix.1999.720p.BluRay.H.264-GRP',
      'id-720',
      'id',
    );
    const textOnly1080 = candidate(
      'The.Matrix.1999.1080p.WEB-DL.H.264-GRP',
      'text-1080',
      'text',
    );

    expect(
      pickUpgrade([idOnly720, textOnly1080], item(), 'auto')?.infoHash,
    ).toBe('text-1080');
  });

  it('never picks a release the profiles reject', () => {
    expect(
      pickUpgrade(
        [candidate('The.Matrix.1999.2160p.HDCAM.H.264-BAD', 'cam')],
        item(),
        'auto',
      ),
    ).toBeNull();
  });
});
