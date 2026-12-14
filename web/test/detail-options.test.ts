import { describe, it, expect } from 'vitest';
import { detailOptionIds } from '../src/lib/detail-options';

const base = { playable: false, retryable: false };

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

  it('adds the subtitle search last', () => {
    expect(detailOptionIds({ playable: true, retryable: true })).toEqual([
      'watched',
      'upgrade',
      'choose',
      'subtitles',
    ]);
  });

  it('never lists advanced download and upgrade together', () => {
    for (const playable of [true, false]) {
      const ids = detailOptionIds({ ...base, playable });
      expect(ids.includes('advanced') && ids.includes('upgrade')).toBe(false);
    }
  });
});

describe('detailOptionIds matrix', () => {
  it('lists each action exactly when its condition holds; never the trailer', () => {
    for (const playable of [true, false]) {
      for (const retryable of [true, false]) {
        const ids: string[] = detailOptionIds({ playable, retryable });
        expect(ids[0]).toBe('watched');
        expect(new Set(ids).size).toBe(ids.length);
        // L10: the trailer stays a visible button, never in "+ Options".
        expect(ids.includes('trailer')).toBe(false);
        expect(ids.includes('upgrade')).toBe(playable);
        expect(ids.includes('choose')).toBe(playable);
        expect(ids.includes('advanced')).toBe(!playable);
        expect(ids.includes('subtitles')).toBe(retryable);
      }
    }
  });
});
