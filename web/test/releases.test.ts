import { describe, it, expect } from 'vitest';
import type { ReleaseOption } from '../src/lib/api';
import {
  isSelectable,
  currentRelease,
  recommendedRelease,
  releaseNote,
  releaseQualityLabel,
  replacementNote,
  replacementRows,
  releaseRows,
  releaseSeedersLabel,
} from '../src/lib/releases';

const GB = 1024 ** 3;

/** The case from the request: the 720p release carries the original audio. */
function release(overrides: Partial<ReleaseOption> = {}): ReleaseOption {
  return {
    id: 'fff666',
    name: 'The.Matrix.1999.720p.WEB-DL.KOREAN.x264.AAC-NTb',
    resolution: '720p',
    source: 'WEB-DL',
    codec: 'H.264',
    bitDepth: null,
    audio: 'AAC',
    sizeBytes: 2 * GB,
    seeders: 40,
    leechers: 4,
    languages: ['Korean'],
    recommended: false,
    current: false,
    eligible: true,
    rejectedReason: null,
    indexer: 'YTS',
    ...overrides,
  };
}

describe('release quality label (S1)', () => {
  it('summarizes resolution, source and codec like the stored quality', () => {
    expect(
      releaseQualityLabel(
        release({ resolution: '1080p', source: 'WEB-DL', codec: 'H.265' }),
      ),
    ).toBe('1080p WEB-DL H.265');
  });

  it('keeps whatever the name does say', () => {
    expect(
      releaseQualityLabel(
        release({ resolution: null, source: 'CAM', codec: 'H.264' }),
      ),
    ).toBe('CAM H.264');
    expect(
      releaseQualityLabel(
        release({ resolution: null, source: null, codec: null }),
      ),
    ).toBe('Unknown quality');
  });
});

describe('release swarm and size labels (S1)', () => {
  it('counts seeders in words', () => {
    expect(releaseSeedersLabel(40)).toBe('40 seeders');
    expect(releaseSeedersLabel(1)).toBe('1 seeder');
    expect(releaseSeedersLabel(0)).toBe('No seeders');
  });

  it('formats the size in the same binary units as the progress bar', () => {
    expect(
      releaseRows([release({ sizeBytes: Math.round(4.2 * GB) })])[0].size,
    ).toBe('4.2 GB');
    expect(releaseRows([release({ sizeBytes: 0 })])[0].size).toBe('0 B');
  });
});

describe('release notes (S1)', () => {
  it('says nothing about a release the profile accepts', () => {
    expect(releaseNote(release())).toBeNull();
  });

  it('explains why the profile would reject it', () => {
    expect(
      releaseNote(
        release({
          eligible: false,
          rejectedReason: 'H.264 10-bit is not playable',
        }),
      ),
    ).toBe('Not eligible for your profile — H.264 10-bit is not playable');
    expect(
      releaseNote(release({ eligible: false, rejectedReason: null })),
    ).toBe('Not eligible for your profile');
  });

  it('explains a release that cannot be chosen at all', () => {
    expect(releaseNote(release({ id: null }))).toBe(
      'No info hash: this release cannot be chosen',
    );
  });
});

describe('release rows (S1)', () => {
  it('keeps the backend order and carries every field the row shows', () => {
    const rows = releaseRows([
      release({ id: 'aaa111', resolution: '1080p', recommended: true }),
      release({ id: 'fff666', languages: ['Korean', 'English'] }),
    ]);

    expect(rows.map((row) => row.id)).toEqual(['aaa111', 'fff666']);
    expect(rows[0]).toMatchObject({
      quality: '1080p WEB-DL H.264',
      size: '2.0 GB',
      seeders: '40 seeders',
      recommended: true,
      eligible: true,
      note: null,
    });
    expect(rows[1].languages).toEqual(['Korean', 'English']);
    expect(rows[1].name).toContain('KOREAN');
  });

  it('only allows choosing a release that carries an id', () => {
    const rows = releaseRows([release(), release({ id: null })]);
    expect(isSelectable(rows[0])).toBe(true);
    expect(isSelectable(rows[1])).toBe(false);
  });

  it('finds the release the backend recommends', () => {
    expect(
      recommendedRelease([
        release({ id: 'aaa111' }),
        release({ id: 'fff666', recommended: true }),
      ])?.id,
    ).toBe('fff666');
    expect(recommendedRelease([release()])).toBeNull();
    expect(recommendedRelease([])).toBeNull();
  });
});

// --- T1: which indexer a release came from (S1) ---------------------------

describe('the indexer label (T1)', () => {
  it('carries the indexer of each row', () => {
    const rows = releaseRows([
      release({ indexer: 'YTS' }),
      release({ id: 'aaa111', indexer: 'The Pirate Bay' }),
    ]);

    expect(rows.map((row) => row.indexer)).toEqual(['YTS', 'The Pirate Bay']);
  });

  it('has no label when the release came from no named indexer', () => {
    expect(releaseRows([release({ indexer: null })])[0].indexer).toBeNull();
  });
});

// --- T2: replacing the file of a playable movie (S1) ----------------------

describe('the current release (T2)', () => {
  it('marks the row the file on disk came from and refuses to choose it', () => {
    const rows = releaseRows([
      release({ id: 'aaa111' }),
      release({ id: 'fff666', current: true }),
    ]);

    expect(rows.map((row) => row.current)).toEqual([false, true]);
    expect(isSelectable(rows[0])).toBe(true);
    expect(isSelectable(rows[1])).toBe(false);
  });

  it('says the row is already the file on disk', () => {
    expect(releaseNote(release({ current: true }))).toBe(
      'This is the file you have now',
    );
  });

  it('finds the current release of a list', () => {
    expect(
      currentRelease([release(), release({ id: 'aaa111', current: true })])
        ?.id,
    ).toBe('aaa111');
    expect(currentRelease([release()])).toBeNull();
    expect(currentRelease([])).toBeNull();
  });
});

describe('replacing the current version (T2)', () => {
  const current = release({ id: 'aaa111', resolution: '1080p', current: true });

  it('notes a lower resolution than the current file', () => {
    expect(replacementNote(release({ resolution: '720p' }), current)).toBe(
      'Lower resolution than your current file',
    );
    expect(replacementNote(release({ resolution: '1080p' }), current)).toBeNull();
    expect(replacementNote(release({ resolution: '2160p' }), current)).toBeNull();
  });

  it('says nothing when either side has no resolution', () => {
    expect(replacementNote(release({ resolution: null }), current)).toBeNull();
    expect(replacementNote(release({ resolution: '720p' }), null)).toBeNull();
  });

  it('keeps the profile note and adds the lower-resolution warning', () => {
    const rows = replacementRows([
      current,
      release({
        id: 'ccc333',
        resolution: '720p',
        eligible: false,
        rejectedReason: 'CAM release',
      }),
    ]);

    expect(rows[0]).toMatchObject({
      current: true,
      note: 'This is the file you have now',
    });
    expect(rows[1]).toMatchObject({
      current: false,
      note: 'Lower resolution than your current file · Not eligible for your profile — CAM release',
    });
  });

  it('allows a lower resolution: the row stays chooseable', () => {
    const rows = replacementRows([current, release({ resolution: '720p' })]);

    expect(isSelectable(rows[0])).toBe(false);
    expect(isSelectable(rows[1])).toBe(true);
  });
});
