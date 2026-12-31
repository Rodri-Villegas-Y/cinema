/**
 * Watched shelf presentation rules (T2/S1, S3, S4).
 *
 * Everything the `/watched` screen decides about its data lives here as pure
 * functions so the grouping, the yearly shelves and the tie wording can be
 * tested without a browser.
 */

import type {
  WatchedCount,
  WatchedFilm,
} from './api';

export interface WatchedYearShelf {
  /** `2026`, or `''` for the films without a release date. */
  key: string;
  label: string;
  films: WatchedFilm[];
}

/**
 * One shelf per release year, newest first, and inside it the latest release
 * first (S8). A film whose exact date is unknown closes its year.
 */
export function groupByYear(
  films: readonly WatchedFilm[],
): WatchedYearShelf[] {
  const sorted = [...films].sort(
    (a, b) =>
      (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '') ||
      a.title.localeCompare(b.title),
  );
  const shelves = new Map<string, WatchedYearShelf>();
  for (const film of sorted) {
    const key = film.year === null ? '' : String(film.year);
    const shelf = shelves.get(key);
    if (shelf) shelf.films.push(film);
    else shelves.set(key, { key, label: key || 'No release date', films: [film] });
  }
  return [...shelves.values()].sort((a, b) => Number(b.key) - Number(a.key));
}

/** Tied names spelled out in a KPI before the rest becomes `+N more`. */
const TIE_NAMES = 2;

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
 * other name with the same count is announced as a tie.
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
  const rest = tiedWith.length - TIE_NAMES;
  const names =
    tiedWith.slice(0, TIE_NAMES).join(', ') + (rest > 0 ? ` +${rest} more` : '');
  const detail =
    tiedWith.length > 0
      ? `${top.count} ${unit} each · tied with ${names}`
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
