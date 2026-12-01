import { describe, it, expect } from 'vitest';
import {
  browseHref,
  movieHref,
  parseRoute,
  watchHref,
  type BrowseFilters,
} from '../src/lib/routes';

const noFilters: BrowseFilters = {
  genreId: null,
  originCountry: null,
  q: null,
};

describe('parseRoute', () => {
  it('maps the root to the dashboard', () => {
    expect(parseRoute('/')).toEqual({ name: 'dashboard' });
    expect(parseRoute('')).toEqual({ name: 'dashboard' });
  });

  it('maps /login and /library', () => {
    expect(parseRoute('/login')).toEqual({ name: 'login' });
    expect(parseRoute('/library')).toEqual({ name: 'library' });
  });

  it('maps /settings', () => {
    expect(parseRoute('/settings')).toEqual({ name: 'settings' });
  });

  it('maps /browse without filters', () => {
    expect(parseRoute('/browse')).toEqual({
      name: 'browse',
      filters: noFilters,
    });
  });

  it('reads the Korean thriller filters back from the query string', () => {
    expect(parseRoute('/browse?genreId=53&originCountry=kr')).toEqual({
      name: 'browse',
      filters: { genreId: 53, originCountry: 'KR', q: null },
    });
  });

  it('reads a search term', () => {
    expect(parseRoute('/browse?q=parasite')).toEqual({
      name: 'browse',
      filters: { genreId: null, originCountry: null, q: 'parasite' },
    });
  });

  it('drops filters it cannot use', () => {
    expect(parseRoute('/browse?genreId=abc&originCountry=KOR&q=++')).toEqual({
      name: 'browse',
      filters: noFilters,
    });
  });

  it('maps /movie/:tmdbId', () => {
    expect(parseRoute('/movie/603')).toEqual({ name: 'detail', tmdbId: 603 });
  });

  it('maps /watch/:itemId to the player', () => {
    expect(parseRoute('/watch/7')).toEqual({ name: 'player', itemId: 7 });
  });

  it('falls back to the dashboard for unknown paths', () => {
    for (const path of [
      '/movie/abc',
      '/movie/0',
      '/watch/abc',
      '/watch/0',
      '/nope',
      '/movie',
      '/watch',
    ]) {
      expect(parseRoute(path), path).toEqual({ name: 'dashboard' });
    }
  });

  it('ignores trailing slashes and query strings on plain routes', () => {
    expect(parseRoute('/library/')).toEqual({ name: 'library' });
    expect(parseRoute('/?utm=1')).toEqual({ name: 'dashboard' });
  });
});

describe('route builders', () => {
  it('builds browse hrefs with only the active filters', () => {
    expect(browseHref({})).toBe('/browse');
    expect(browseHref(noFilters)).toBe('/browse');
    expect(browseHref({ genreId: 53, originCountry: 'KR', q: null })).toBe(
      '/browse?genreId=53&originCountry=KR',
    );
    expect(
      browseHref({ genreId: null, originCountry: null, q: 'hope 2026' }),
    ).toBe('/browse?q=hope%202026');
  });

  it('round-trips through parseRoute', () => {
    const filters: BrowseFilters = {
      genreId: 53,
      originCountry: 'KR',
      q: null,
    };
    expect(parseRoute(browseHref(filters))).toEqual({
      name: 'browse',
      filters,
    });
  });

  it('builds detail hrefs', () => {
    expect(movieHref(603)).toBe('/movie/603');
  });

  it('builds watch hrefs', () => {
    expect(watchHref(7)).toBe('/watch/7');
  });

  it('round-trips a watch href through parseRoute', () => {
    expect(parseRoute(watchHref(7))).toEqual({ name: 'player', itemId: 7 });
  });
});
