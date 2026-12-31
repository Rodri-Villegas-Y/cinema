/**
 * Watched shelf presentation rules (T2/S1, S3, S4).
 *
 * Everything the `/watched` screen decides about its data lives here as pure
 * functions so the grouping, the capped shelf and the tie wording can be
 * tested without a browser.
 */

import type {
  WatchedCount,
  WatchedFilm,
} from './api';

/** How many pieces one decade shelf shows before the "+N more" control. */
export const WATCHED_SHELF_CAP = 5;

export interface WatchedDecadeShelf {
  decade: number | null;
  label: string;
  films: WatchedFilm[];
}

export function decadeOf(year: number | null): number | null {
  if (year === null || !Number.isFinite(year)) return null;
  return Math.floor(year / 10) * 10;
}

export function decadeLabel(decade: number | null): string {
  return decade === null ? 'No release year' : `The ${decade}s`;
}

/**
 * Shelf groups in descending release decade, unknown years last; inside a
 * decade the backend order (year desc, title asc) is kept.
 */
export function groupByDecade(
  films: readonly WatchedFilm[],
): WatchedDecadeShelf[] {
  const sorted = [...films].sort((a, b) => {
    const ay = a.year ?? Number.NEGATIVE_INFINITY;
    const by = b.year ?? Number.NEGATIVE_INFINITY;
    if (ay !== by) return by - ay;
    return a.title.localeCompare(b.title);
  });

  const groups = new Map<number | null, WatchedFilm[]>();
  for (const film of sorted) {
    const decade = decadeOf(film.year);
    const list = groups.get(decade);
    if (list) list.push(film);
    else groups.set(decade, [film]);
  }

  return [...groups.entries()]
    .sort(([a], [b]) => {
      if (a === null) return 1;
      if (b === null) return -1;
      return b - a;
    })
    .map(([decade, list]) => ({
      decade,
      label: decadeLabel(decade),
      films: list,
    }));
}

export interface WatchedTopCount {
  winner: string | null;
  count: number;
  tiedWith: string[];
  detail: string;
}

function sortedCounts(entries: readonly WatchedCount[]): WatchedCount[] {
  return [...entries]
    .filter((entry) => entry.name.trim() !== '' && entry.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * The top name of a count list (S4): the winner is the first one, and every
 * other name with the same count is spelled out instead of hidden.
 */
export function topCount(entries: readonly WatchedCount[]): WatchedTopCount {
  const sorted = sortedCounts(entries);
  if (sorted.length === 0) {
    return {
      winner: null,
      count: 0,
      tiedWith: [],
      detail: 'No data yet',
    };
  }
  const top = sorted[0];
  const tiedWith = sorted
    .filter((entry) => entry.count === top.count)
    .slice(1)
    .map((entry) => entry.name);
  const unit = top.count === 1 ? 'film' : 'films';
  const detail =
    tiedWith.length > 0
      ? `${top.count} ${unit} each · tied with ${tiedWith.join(', ')}`
      : `${top.count} ${unit}`;
  return {
    winner: top.name,
    count: top.count,
    tiedWith,
    detail,
  };
}

/** Whole hours of the watched shelf, rounded from the backend minutes. */
export function watchedHours(minutes: number): number {
  const safe = Number.isFinite(minutes) && minutes > 0 ? minutes : 0;
  return Math.round(safe / 60);
}

/** `from 1948 to 2023` for the total KPI, or `null` when no film has a year. */
export function watchedYearRange(
  films: readonly WatchedFilm[],
): string | null {
  const years = films
    .map((film) => film.year)
    .filter(
      (year): year is number =>
        typeof year === 'number' && Number.isFinite(year),
    );
  if (years.length === 0) return null;
  const min = Math.min(...years);
  const max = Math.max(...years);
  return min === max ? String(min) : `from ${min} to ${max}`;
}
