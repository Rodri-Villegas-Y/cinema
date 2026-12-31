/**
 * Client-side routing without a router dependency.
 *
 * The SPA runs under two very different servers: Vite in development and the
 * backend's history fallback in production. Both hand any path to
 * `index.html`, so routes are plain paths parsed here. Every Browse filter —
 * genre, country, year range, cast, director, title and page — lives in the
 * query string, so opening a movie and pressing Back restores the same
 * filtered page (S4). Keeping the parser pure makes the mapping testable.
 */

/** A cast/director filter: the TMDB id plus the display name kept in the URL. */
export interface PersonFilter {
  id: number;
  name: string;
}

export interface BrowseFilters {
  genreId: number | null;
  originCountry: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  cast: PersonFilter | null;
  director: PersonFilter | null;
  q: string | null;
  /** 1-based results page; filters and page are independent. */
  page: number;
}

export type Route =
  | { name: 'login' }
  | { name: 'dashboard' }
  | { name: 'browse'; filters: BrowseFilters }
  | { name: 'detail'; tmdbId: number }
  | { name: 'library'; listId?: number }
  | { name: 'watched' }
  | { name: 'settings' }
  | { name: 'player'; itemId: number };

export const EMPTY_FILTERS: BrowseFilters = {
  genreId: null,
  originCountry: null,
  yearFrom: null,
  yearTo: null,
  cast: null,
  director: null,
  q: null,
  page: 1,
};

/** Event fired after every in-app navigation (history API has no event). */
export const NAVIGATE_EVENT = 'cinema:navigate';

function readSearch(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
}

/** A release year from the URL; anything that is not 4 digits is dropped. */
function readYear(raw: string | null): number | null {
  const value = Number(raw ?? '');
  return Number.isInteger(value) && value >= 1000 && value <= 9999
    ? value
    : null;
}

/**
 * A person filter as it travels in the URL: `<tmdbId>:<display name>` (the
 * name URL-encoded, so the id alone is enough to keep filtering).
 */
function readPerson(raw: string | null): PersonFilter | null {
  const match = /^(\d+)(?::(.*))?$/.exec((raw ?? '').trim());
  if (!match) return null;
  const id = Number(match[1]);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { id, name: (match[2] ?? '').trim() };
}

function writePerson(person: PersonFilter): string {
  return person.name
    ? `${person.id}:${encodeURIComponent(person.name)}`
    : String(person.id);
}

function readFilters(search: URLSearchParams): BrowseFilters {
  const rawGenre = Number(search.get('genreId'));
  const genreId = Number.isInteger(rawGenre) && rawGenre > 0 ? rawGenre : null;

  const rawCountry = (search.get('originCountry') ?? '').trim().toUpperCase();
  const originCountry = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : null;

  const yearFrom = readYear(search.get('yearFrom'));
  const yearTo = readYear(search.get('yearTo'));
  // An inverted window matches nothing and the backend rejects it: drop it
  // instead of sending the user to an error page.
  const inverted = yearFrom !== null && yearTo !== null && yearFrom > yearTo;

  const rawQuery = (search.get('q') ?? '').trim();
  const q = rawQuery.length > 0 ? rawQuery : null;

  const rawPage = Number(search.get('page') ?? 1);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;

  return {
    genreId,
    originCountry,
    yearFrom: inverted ? null : yearFrom,
    yearTo: inverted ? null : yearTo,
    cast: readPerson(search.get('cast')),
    director: readPerson(search.get('director')),
    q,
    page,
  };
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
  if (path === '/library') {
    // L12: the open list lives in the URL so Back from a detail returns to it.
    const listId = Number(query.get('list'));
    return Number.isInteger(listId) && listId > 0
      ? { name: 'library', listId }
      : { name: 'library' };
  }
  if (path === '/watched') return { name: 'watched' };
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
  if (filters.yearFrom) parts.push(`yearFrom=${filters.yearFrom}`);
  if (filters.yearTo) parts.push(`yearTo=${filters.yearTo}`);
  if (filters.cast) parts.push(`cast=${writePerson(filters.cast)}`);
  if (filters.director) parts.push(`director=${writePerson(filters.director)}`);
  if (filters.q) parts.push(`q=${encodeURIComponent(filters.q)}`);
  if (filters.page && filters.page > 1) parts.push(`page=${filters.page}`);
  return parts.length > 0 ? `/browse?${parts.join('&')}` : '/browse';
}

export function movieHref(tmdbId: number): string {
  return `/movie/${tmdbId}`;
}

/** Watched shelf URL (T2). */
export function watchedHref(): string {
  return '/watched';
}

/** Player URL for a library item (the item id, not the TMDB id). */
export function watchHref(itemId: number): string {
  return `/watch/${itemId}`;
}

/**
 * In-app history depth. `navigate()` stamps every entry it pushes with how
 * many app entries sit behind it, so the detail "Back" button can tell an
 * in-app arrival (go back and keep the Browse filters/page, S4) from a deep
 * link (nothing of ours behind: open Browse instead of leaving the app).
 */
export interface AppHistoryState {
  cinemaDepth: number;
  /** The app location this entry was pushed from (L12). */
  cinemaFrom?: string;
}

function depthOf(state: unknown): number {
  const depth = (state as Partial<AppHistoryState> | null)?.cinemaDepth;
  return typeof depth === 'number' && Number.isInteger(depth) && depth > 0
    ? depth
    : 0;
}

/** The state to push on top of `current`. */
export function nextHistoryState(
  current: unknown,
  from?: string,
): AppHistoryState {
  const next: AppHistoryState = { cinemaDepth: depthOf(current) + 1 };
  if (from !== undefined) next.cinemaFrom = from;
  return next;
}

export type BackAction = { kind: 'history' } | { kind: 'navigate'; to: string };

/** What the detail "Back" does from the current history entry. */
export function backAction(current: unknown): BackAction {
  return depthOf(current) > 0
    ? { kind: 'history' }
    : { kind: 'navigate', to: browseHref({}) };
}

/** Library URL, with the open list when there is one (L12). */
export function libraryHref(listId: number | null): string {
  return listId === null ? '/library' : `/library?list=${listId}`;
}

export type PlayerBackAction =
  | { kind: 'history' }
  | { kind: 'replace'; to: string };

/**
 * The player's Back (L12). Opened from the movie's own detail: go back in
 * history, so the detail's Back then returns to the list/library before it.
 * Opened from anywhere else: replace the player entry with the detail, so
 * the player is never left behind it in history (no movie <-> watch loop).
 */
export function playerBackAction(
  current: unknown,
  /** The movie's detail; `null`/`/library` while unknown or unresolved. */
  detailHref: string | null,
): PlayerBackAction {
  const from = (current as Partial<AppHistoryState> | null)?.cinemaFrom;
  const fromDetail = typeof from === 'string' && /^\/movie\/\d+$/.test(from);
  const known = detailHref !== null && detailHref !== '/library';
  if (depthOf(current) > 0 && fromDetail && (!known || from === detailHref)) {
    return { kind: 'history' };
  }
  return { kind: 'replace', to: detailHref ?? '/library' };
}
