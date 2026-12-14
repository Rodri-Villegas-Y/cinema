import { describe, it, expect } from 'vitest';
import {
  backAction,
  libraryHref,
  playerBackAction,
  browseHref,
  nextHistoryState,
  movieHref,
  parseRoute,
  watchHref,
  type BrowseFilters,
} from '../src/lib/routes';

const noFilters: BrowseFilters = {
  genreId: null,
  originCountry: null,
  yearFrom: null,
  yearTo: null,
  cast: null,
  director: null,
  q: null,
  page: 1,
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
      filters: { ...noFilters, genreId: 53, originCountry: 'KR' },
    });
  });

  it('reads a search term', () => {
    expect(parseRoute('/browse?q=parasite')).toEqual({
      name: 'browse',
      filters: { ...noFilters, q: 'parasite' },
    });
  });

  it('drops filters it cannot use', () => {
    expect(parseRoute('/browse?genreId=abc&originCountry=KOR&q=++')).toEqual({
      name: 'browse',
      filters: noFilters,
    });
  });

  it('reads the page together with the filters (S4)', () => {
    expect(parseRoute('/browse?genreId=53&originCountry=KR&page=3')).toEqual({
      name: 'browse',
      filters: { ...noFilters, genreId: 53, originCountry: 'KR', page: 3 },
    });
  });

  it.each(['0', '-2', 'abc', '', '1.5'])(
    'falls back to page 1 for page=%s',
    (raw) => {
      expect(parseRoute(`/browse?page=${raw}`)).toEqual({
        name: 'browse',
        filters: noFilters,
      });
    },
  );

  it('reads the year range (S13)', () => {
    expect(parseRoute('/browse?yearFrom=2000&yearTo=2024')).toEqual({
      name: 'browse',
      filters: { ...noFilters, yearFrom: 2000, yearTo: 2024 },
    });
  });

  it('drops a year that is not a 4-digit number', () => {
    expect(parseRoute('/browse?yearFrom=19&yearTo=20x4')).toEqual({
      name: 'browse',
      filters: noFilters,
    });
  });

  it('drops an inverted year range but keeps the other filters', () => {
    expect(parseRoute('/browse?yearFrom=2024&yearTo=2000&genreId=53')).toEqual({
      name: 'browse',
      filters: { ...noFilters, genreId: 53 },
    });
  });

  it('reads cast and director with their display names (S16, S17)', () => {
    expect(
      parseRoute(
        '/browse?cast=17279:Song%20Kang-ho&director=138:Park%20Chan-wook',
      ),
    ).toEqual({
      name: 'browse',
      filters: {
        ...noFilters,
        cast: { id: 17279, name: 'Song Kang-ho' },
        director: { id: 138, name: 'Park Chan-wook' },
      },
    });
  });

  it('keeps a bare person id without a display name', () => {
    expect(parseRoute('/browse?cast=17279')).toEqual({
      name: 'browse',
      filters: { ...noFilters, cast: { id: 17279, name: '' } },
    });
  });

  it.each(['abc', '0:Song', ':Song', '-5:Song', 'Song%20Kang-ho'])(
    'drops the unparsable person value %s',
    (raw) => {
      expect(parseRoute(`/browse?cast=${raw}&director=${raw}`)).toEqual({
        name: 'browse',
        filters: noFilters,
      });
    },
  );

  it('keeps a name that contains a colon', () => {
    expect(parseRoute('/browse?cast=9:A%3AB')).toEqual({
      name: 'browse',
      filters: { ...noFilters, cast: { id: 9, name: 'A:B' } },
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
    expect(browseHref({ ...noFilters, genreId: 53, originCountry: 'KR' })).toBe(
      '/browse?genreId=53&originCountry=KR',
    );
    expect(browseHref({ ...noFilters, q: 'hope 2026' })).toBe(
      '/browse?q=hope%202026',
    );
  });

  it('writes the page only when it is past the first one (S4)', () => {
    expect(browseHref({ ...noFilters, page: 1 })).toBe('/browse');
    expect(browseHref({ ...noFilters, genreId: 53, page: 3 })).toBe(
      '/browse?genreId=53&page=3',
    );
  });

  it('writes the year range and the people filters', () => {
    const href = browseHref({
      ...noFilters,
      yearFrom: 2000,
      yearTo: 2024,
      cast: { id: 17279, name: 'Song Kang-ho' },
      director: { id: 138, name: 'Park Chan-wook' },
    });
    expect(href).toBe(
      '/browse?yearFrom=2000&yearTo=2024' +
        '&cast=17279:Song%20Kang-ho&director=138:Park%20Chan-wook',
    );
  });

  it('round-trips through parseRoute', () => {
    const filters: BrowseFilters = {
      genreId: 53,
      originCountry: 'KR',
      yearFrom: 2000,
      yearTo: 2024,
      cast: { id: 17279, name: 'Song Kang-ho' },
      director: { id: 138, name: 'Park Chan-wook' },
      q: 'thriller & co',
      page: 4,
    };
    expect(parseRoute(browseHref(filters))).toEqual({
      name: 'browse',
      filters,
    });
  });

  it('round-trips a bare href and keeps page 1 out of the URL', () => {
    expect(parseRoute(browseHref(noFilters))).toEqual({
      name: 'browse',
      filters: noFilters,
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

describe('in-app history (detail Back)', () => {
  it('counts the in-app depth of each pushed entry', () => {
    expect(nextHistoryState(null)).toEqual({ cinemaDepth: 1 });
    expect(nextHistoryState({ cinemaDepth: 1 })).toEqual({ cinemaDepth: 2 });
    expect(nextHistoryState({ cinemaDepth: 'x' })).toEqual({ cinemaDepth: 1 });
  });

  it('goes back in history only when the previous entry is ours', () => {
    expect(backAction({ cinemaDepth: 2 })).toEqual({ kind: 'history' });
    expect(backAction({ cinemaDepth: 1 })).toEqual({ kind: 'history' });
    // Opened directly (deep link, new tab, TV bookmark): no app entry behind.
    expect(backAction(null)).toEqual({ kind: 'navigate', to: '/browse' });
    expect(backAction({ cinemaDepth: 0 })).toEqual({
      kind: 'navigate',
      to: '/browse',
    });
    expect(backAction('junk')).toEqual({ kind: 'navigate', to: '/browse' });
  });
});

describe('library list in the URL (L12 #1)', () => {
  it('parses ?list=<id> as the open list', () => {
    expect(parseRoute('/library?list=4')).toEqual({ name: 'library', listId: 4 });
  });

  it('ignores a missing or invalid list id', () => {
    expect(parseRoute('/library')).toEqual({ name: 'library' });
    expect(parseRoute('/library?list=x')).toEqual({ name: 'library' });
    expect(parseRoute('/library?list=-2')).toEqual({ name: 'library' });
  });

  it('builds the library href with and without a list', () => {
    expect(libraryHref(null)).toBe('/library');
    expect(libraryHref(4)).toBe('/library?list=4');
    expect(parseRoute(libraryHref(7))).toEqual({ name: 'library', listId: 7 });
  });
});

describe('history entries remember where they came from (L12 #2)', () => {
  it('records the previous location when one is given', () => {
    expect(nextHistoryState(null, '/movie/603')).toEqual({
      cinemaDepth: 1,
      cinemaFrom: '/movie/603',
    });
    expect(nextHistoryState({ cinemaDepth: 2, cinemaFrom: '/x' })).toEqual({
      cinemaDepth: 3,
    });
  });
});

describe('playerBackAction (L12 #2)', () => {
  it('goes back in history when the player was opened from that movie', () => {
    expect(
      playerBackAction({ cinemaDepth: 2, cinemaFrom: '/movie/603' }, '/movie/603'),
    ).toEqual({ kind: 'history' });
  });

  it('replaces the player entry when it came from elsewhere', () => {
    expect(
      playerBackAction({ cinemaDepth: 2, cinemaFrom: '/library' }, '/movie/603'),
    ).toEqual({ kind: 'replace', to: '/movie/603' });
    expect(playerBackAction(null, '/movie/603')).toEqual({
      kind: 'replace',
      to: '/movie/603',
    });
  });
});

describe('L12 navigation flows', () => {
  it('list -> detail -> player: both Backs go back in history', () => {
    const detail = nextHistoryState({ cinemaDepth: 1 }, '/library?list=4');
    const player = nextHistoryState(detail, '/movie/603');
    expect(playerBackAction(player, '/movie/603')).toEqual({ kind: 'history' });
    expect(backAction(detail)).toEqual({ kind: 'history' });
  });

  it('library Play: the player entry is replaced, so the detail Back goes back', () => {
    const player = nextHistoryState(null, '/library');
    expect(playerBackAction(player, '/movie/603')).toEqual({
      kind: 'replace',
      to: '/movie/603',
    });
    expect(backAction(player)).toEqual({ kind: 'history' });
  });

  it('deep-linked player: replace, then the detail Back opens Browse', () => {
    expect(playerBackAction(null, '/movie/603')).toEqual({
      kind: 'replace',
      to: '/movie/603',
    });
    expect(backAction(null)).toEqual({ kind: 'navigate', to: '/browse' });
  });

  it('rejects a zero or empty list id', () => {
    expect(parseRoute('/library?list=0')).toEqual({ name: 'library' });
    expect(parseRoute('/library?list=')).toEqual({ name: 'library' });
  });
});

describe('playerBackAction without a resolved movie (review R3-004)', () => {
  it('goes back to the detail it was opened from while the item is unknown', () => {
    const player = nextHistoryState({ cinemaDepth: 1 }, '/movie/603');
    expect(playerBackAction(player, null)).toEqual({ kind: 'history' });
    expect(playerBackAction(player, '/library')).toEqual({ kind: 'history' });
  });

  it('falls back to the library when it was not opened from a detail', () => {
    const player = nextHistoryState({ cinemaDepth: 1 }, '/library?list=4');
    expect(playerBackAction(player, null)).toEqual({
      kind: 'replace',
      to: '/library',
    });
    expect(playerBackAction(null, null)).toEqual({
      kind: 'replace',
      to: '/library',
    });
  });
});

describe('playerBackAction matrix (R3-004 follow-up)', () => {
  const from = (f: string) => nextHistoryState({ cinemaDepth: 1 }, f);

  it('replaces with the resolved detail when opened from another movie', () => {
    expect(playerBackAction(from('/movie/1'), '/movie/2')).toEqual({
      kind: 'replace',
      to: '/movie/2',
    });
  });

  it('replaces with the detail when opened from a list, resolved', () => {
    expect(playerBackAction(from('/library?list=4'), '/movie/603')).toEqual({
      kind: 'replace',
      to: '/movie/603',
    });
  });

  it('a deep link to an item that is gone goes to the library', () => {
    expect(playerBackAction(null, '/library')).toEqual({
      kind: 'replace',
      to: '/library',
    });
  });

  it('never loops: list -> detail -> watch -> Back (unresolved) -> detail Back leaves', () => {
    const detail = from('/library?list=4');
    const player = nextHistoryState(detail, '/movie/603');
    expect(playerBackAction(player, null)).toEqual({ kind: 'history' });
    expect(backAction(detail)).toEqual({ kind: 'history' });
  });
});
