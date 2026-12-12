import { describe, it, expect } from 'vitest';
import { detailOptionIds } from '../src/lib/detail-options';

const base = { playable: false, hasTrailer: false, retryable: false };

describe('detailOptionIds', () => {
  it('always offers watched, plus advanced download when not playable', () => {
    expect(detailOptionIds(base)).toEqual(['watched', 'advanced']);
  });

  it('offers upgrade and choose-version instead when playable', () => {
    expect(detailOptionIds({ ...base, playable: true })).toEqual([
      'watched',
      'upgrade',
      'choose',
    ]);
  });

  it('adds the trailer after watched and the subtitle search last', () => {
    expect(
      detailOptionIds({ playable: true, hasTrailer: true, retryable: true }),
    ).toEqual(['watched', 'trailer', 'upgrade', 'choose', 'subtitles']);
  });

  it('never lists advanced download and upgrade together', () => {
    for (const playable of [true, false]) {
      const ids = detailOptionIds({ ...base, playable });
      expect(ids.includes('advanced') && ids.includes('upgrade')).toBe(false);
    }
  });
});

describe('detailOptionIds matrix', () => {
  it('lists each action exactly when its condition holds', () => {
    for (const playable of [true, false]) {
      for (const hasTrailer of [true, false]) {
        for (const retryable of [true, false]) {
          const ids = detailOptionIds({ playable, hasTrailer, retryable });
          expect(ids[0]).toBe('watched');
          expect(new Set(ids).size).toBe(ids.length);
          expect(ids.includes('trailer')).toBe(hasTrailer);
          expect(ids.includes('upgrade')).toBe(playable);
          expect(ids.includes('choose')).toBe(playable);
          expect(ids.includes('advanced')).toBe(!playable);
          expect(ids.includes('subtitles')).toBe(retryable);
        }
      }
    }
  });
});
