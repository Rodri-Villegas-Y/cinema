/**
 * Client-side routing without a router dependency.
 *
 * The SPA runs under two very different servers: Vite in development and the
 * backend's history fallback in production. Both hand any path to
 * `index.html`, so routes are plain paths parsed here. Keeping the parser
 * pure makes the mapping (including the Korean-thriller example) testable.
 */

export interface BrowseFilters {
  genreId: number | null;
  originCountry: string | null;
  q: string | null;
}

export type Route =
  | { name: 'login' }
  | { name: 'dashboard' }
  | { name: 'browse'; filters: BrowseFilters }
  | { name: 'detail'; tmdbId: number }
  | { name: 'library' }
  | { name: 'settings' }
  | { name: 'player'; itemId: number };

export const EMPTY_FILTERS: BrowseFilters = {
  genreId: null,
  originCountry: null,
  q: null,
};

/** Event fired after every in-app navigation (history API has no event). */
export const NAVIGATE_EVENT = 'cinema:navigate';

function readSearch(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
}

function readFilters(search: URLSearchParams): BrowseFilters {
  const rawGenre = Number(search.get('genreId'));
  const genreId = Number.isInteger(rawGenre) && rawGenre > 0 ? rawGenre : null;

  const rawCountry = (search.get('originCountry') ?? '').trim().toUpperCase();
  const originCountry = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : null;

  const rawQuery = (search.get('q') ?? '').trim();
  const q = rawQuery.length > 0 ? rawQuery : null;

  return { genreId, originCountry, q };
}

/**
 * Parse a location — a pathname or a full `/path?query` href — into a route.
 * An explicit `search` argument wins over a query inside `location`.
 */
export function parseRoute(location: string, search = ''): Route {
  const [rawPath, embeddedQuery = ''] = location.split('?');
  const path = rawPath.replace(/\/+$/, '') || '/';
  const query = readSearch(search || embeddedQuery);

  if (path === '/') return { name: 'dashboard' };
  if (path === '/login') return { name: 'login' };
  if (path === '/library') return { name: 'library' };
  if (path === '/settings') return { name: 'settings' };
  if (path === '/browse') {
    return { name: 'browse', filters: readFilters(query) };
  }

  const detail = /^\/movie\/(\d+)$/.exec(path);
  if (detail) {
    const tmdbId = Number(detail[1]);
    if (Number.isInteger(tmdbId) && tmdbId > 0) {
      return { name: 'detail', tmdbId };
    }
  }

  const watch = /^\/watch\/(\d+)$/.exec(path);
  if (watch) {
    const itemId = Number(watch[1]);
    if (Number.isInteger(itemId) && itemId > 0) {
      return { name: 'player', itemId };
    }
  }

  return { name: 'dashboard' };
}

/** Browse URL for a filter set; only active filters reach the query string. */
export function browseHref(filters: Partial<BrowseFilters>): string {
  const parts: string[] = [];
  if (filters.genreId) parts.push(`genreId=${filters.genreId}`);
  if (filters.originCountry) {
    parts.push(`originCountry=${filters.originCountry.toUpperCase()}`);
  }
  if (filters.q) parts.push(`q=${encodeURIComponent(filters.q)}`);
  return parts.length > 0 ? `/browse?${parts.join('&')}` : '/browse';
}

export function movieHref(tmdbId: number): string {
  return `/movie/${tmdbId}`;
}

/** Player URL for a library item (the item id, not the TMDB id). */
export function watchHref(itemId: number): string {
  return `/watch/${itemId}`;
}
