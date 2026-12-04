import { describe, it, expect } from 'vitest';
import type { CastMember } from '../src/lib/api';
import {
  MAIN_CAST_LIMIT,
  castInitials,
  formatRuntime,
  movieCastHref,
  movieDirectorHref,
  originalTitleLine,
  synopsisOverflows,
  topCast,
  trailerEmbedUrl,
} from '../src/lib/movie-details';

function member(overrides: Partial<CastMember> = {}): CastMember {
  return {
    id: 1,
    name: 'Keanu Reeves',
    character: 'Neo',
    profilePath: '/keanu.jpg',
    order: 0,
    ...overrides,
  };
}

describe('formatRuntime (S11)', () => {
  it('formats hours and minutes the way the poster line does', () => {
    expect(formatRuntime(132)).toBe('2 h 12 min');
    expect(formatRuntime(121)).toBe('2 h 1 min');
  });

  it('drops the hours when there are none', () => {
    expect(formatRuntime(58)).toBe('58 min');
    expect(formatRuntime(59)).toBe('59 min');
  });

  it('keeps whole hours readable', () => {
    expect(formatRuntime(120)).toBe('2 h');
    expect(formatRuntime(60)).toBe('1 h');
  });

  it('hides a runtime TMDB does not have', () => {
    expect(formatRuntime(null)).toBeNull();
    expect(formatRuntime(undefined)).toBeNull();
    expect(formatRuntime(0)).toBeNull();
    expect(formatRuntime(-12)).toBeNull();
    expect(formatRuntime(Number.NaN)).toBeNull();
  });

  it('rounds a fractional runtime to whole minutes', () => {
    expect(formatRuntime(136.4)).toBe('2 h 16 min');
  });
});

describe('originalTitleLine (S10)', () => {
  it('labels a genuinely different original title', () => {
    expect(originalTitleLine('Parasite', '기생충')).toBe(
      'Título original: 기생충',
    );
    expect(originalTitleLine('Spirited Away', '千と千尋の神隠し')).toBe(
      'Título original: 千と千尋の神隠し',
    );
  });

  it('hides the line when the two titles are the same', () => {
    expect(originalTitleLine('The Matrix', 'The Matrix')).toBeNull();
    // Capitalisation and padding are not a difference worth a line.
    expect(originalTitleLine('The Matrix', '  the matrix ')).toBeNull();
  });

  it('hides the line when TMDB has no original title', () => {
    expect(originalTitleLine('The Matrix', '')).toBeNull();
    expect(originalTitleLine('The Matrix', '   ')).toBeNull();
    expect(originalTitleLine('The Matrix', null)).toBeNull();
    expect(originalTitleLine('The Matrix', undefined)).toBeNull();
  });
});

describe('topCast (S14)', () => {
  it('orders by TMDB billing order and keeps the first 10', () => {
    const cast = Array.from({ length: 14 }, (_unused, order) =>
      member({ id: 100 + order, name: `Actor ${order}`, order }),
    );
    const shuffled = [...cast].reverse();

    const picked = topCast(shuffled);

    expect(picked).toHaveLength(MAIN_CAST_LIMIT);
    expect(MAIN_CAST_LIMIT).toBe(10);
    expect(picked.map((entry) => entry.order)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
  });

  it('leaves the payload it was given untouched', () => {
    const cast = [member({ id: 2, order: 1 }), member({ id: 1, order: 0 })];
    const before = [...cast];
    topCast(cast);
    expect(cast).toEqual(before);
  });

  it('handles an empty or missing list', () => {
    expect(topCast([])).toEqual([]);
    expect(topCast(null)).toEqual([]);
    expect(topCast(undefined)).toEqual([]);
  });
});

describe('castInitials (S14)', () => {
  it('uses the first letter of the first two names', () => {
    expect(castInitials('Song Kang-ho')).toBe('SK');
    expect(castInitials('Bong Joon-ho')).toBe('BJ');
    expect(castInitials('Keanu Charles Reeves')).toBe('KC');
  });

  it('falls back to one letter for a single name', () => {
    expect(castInitials('Cher')).toBe('C');
    expect(castInitials('  cher ')).toBe('C');
  });

  it('returns nothing for a blank name', () => {
    expect(castInitials('')).toBe('');
    expect(castInitials('   ')).toBe('');
  });
});

describe('person filter links (S14)', () => {
  it('links a cast member to the Browse cast filter', () => {
    expect(movieCastHref({ id: 17279, name: 'Song Kang-ho' })).toBe(
      '/browse?cast=17279:Song%20Kang-ho',
    );
  });

  it('links a director to the Browse director filter', () => {
    expect(movieDirectorHref({ id: 9340, name: 'Lana Wachowski' })).toBe(
      '/browse?director=9340:Lana%20Wachowski',
    );
  });
});

describe('synopsisOverflows (S15)', () => {
  it('reports text taller than the clamped box', () => {
    expect(synopsisOverflows({ scrollHeight: 160, clientHeight: 60 })).toBe(
      true,
    );
  });

  it('reports text that fits as not overflowing', () => {
    expect(synopsisOverflows({ scrollHeight: 60, clientHeight: 60 })).toBe(
      false,
    );
    // Sub-pixel rounding must not invent a toggle.
    expect(synopsisOverflows({ scrollHeight: 60.5, clientHeight: 60 })).toBe(
      false,
    );
  });

  it('reports an unmeasurable box as not overflowing', () => {
    expect(synopsisOverflows({ scrollHeight: 0, clientHeight: 0 })).toBe(false);
  });
});

describe('trailerEmbedUrl (S20)', () => {
  it('builds a privacy-friendly autoplay embed for the YouTube id', () => {
    expect(trailerEmbedUrl('abc123XYZ_-')).toBe(
      'https://www.youtube-nocookie.com/embed/abc123XYZ_-?autoplay=1&rel=0&modestbranding=1',
    );
  });

  it('is null without a trailer or with an id that is not a plain YouTube id', () => {
    expect(trailerEmbedUrl(null)).toBeNull();
    expect(trailerEmbedUrl(undefined)).toBeNull();
    expect(trailerEmbedUrl('')).toBeNull();
    expect(trailerEmbedUrl('a"onload="x')).toBeNull();
  });
});
