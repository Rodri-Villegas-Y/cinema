import { describe, it, expect } from 'vitest';
import {
  WATCHED_PILL_LABEL,
  isWatched,
  watchedSet,
  watchedToggle,
} from '../src/lib/watched';

describe('watched lookup (S19)', () => {
  it('builds a lookup of the marked TMDB ids', () => {
    const ids = watchedSet([603, 550]);

    expect(ids.has(603)).toBe(true);
    expect(ids.has(550)).toBe(true);
    expect(ids.has(27205)).toBe(false);
  });

  it('answers for a single movie and tolerates an empty list', () => {
    expect(isWatched([603], 603)).toBe(true);
    expect(isWatched([603], 550)).toBe(false);
    expect(isWatched([], 603)).toBe(false);
  });

  it('labels the poster pill with a word, not only an eye', () => {
    expect(WATCHED_PILL_LABEL).toBe('Watched');
  });
});

describe('watched toggle (S19)', () => {
  it('offers to mark an unwatched movie', () => {
    expect(watchedToggle(false, 'The Matrix')).toEqual({
      pressed: false,
      glyph: '👁',
      label: 'Mark as watched',
      ariaLabel: 'Mark The Matrix as watched',
    });
  });

  it('reports the pressed state and offers to clear it', () => {
    expect(watchedToggle(true, 'The Matrix')).toEqual({
      pressed: true,
      glyph: '👁',
      label: 'Watched',
      ariaLabel: 'Mark The Matrix as unwatched',
    });
  });
});
