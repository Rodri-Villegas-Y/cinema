/**
 * Persistent TMDB metadata cache for the watched overview
 * (odd/tasks/watched-shelf.md, T1/S1-S2-S4).
 *
 * The watched shelf needs title, year, runtime, genres, country, rating,
 * poster, directors and top-billed cast for every watched movie. Fetching
 * them from TMDB on every page load would be slow and would break the shelf
 * during an outage, so rows are kept in `movie_meta` with a 30-day TTL.
 * Reads return the stored row even when stale: the route uses a stale row as
 * the fallback when TMDB cannot refresh it.
 */

import type { Db } from './db.js';
import { MAIN_CAST_LIMIT, type TmdbMovieDetails } from './tmdb.js';

export const MOVIE_META_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface MovieMeta {
  tmdbId: number;
  title: string;
  /** `YYYY-MM-DD`; `null` when TMDB has none. */
  releaseDate: string | null;
  year: number | null;
  runtime: number | null;
  genres: string[];
  directors: string[];
  cast: string[];
  country: string | null;
  rating: number | null;
  posterPath: string | null;
  /** Epoch ms of the last successful TMDB fetch. */
  fetchedAt: number;
}

export type MovieMetaInput = Omit<MovieMeta, 'fetchedAt'>;

export interface MovieMetaStore {
  /** The stored row, fresh or stale; `null` when it was never cached. */
  get(tmdbId: number): MovieMeta | null;
  /** Insert or replace a row, stamping `fetched_at` from the store clock. */
  put(meta: MovieMetaInput): MovieMeta;
  /** Whether the row is still inside the 30-day TTL. */
  isFresh(meta: MovieMeta): boolean;
}

export interface MovieMetaOptions {
  /** Injectable clock for TTL tests. */
  now?: () => number;
  /** Override the TTL only in focused unit tests; defaults to 30 days. */
  ttlMs?: number;
}

interface MovieMetaRow {
  tmdb_id: number;
  title: string;
  release_date: string | null;
  year: number | null;
  runtime: number | null;
  genres: string;
  directors: string;
  cast_names: string;
  country: string | null;
  rating: number | null;
  poster_path: string | null;
  fetched_at: number;
}

function parseList(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

/** Drop repeated names while keeping their first appearance (billing order). */
function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** Map a TMDB detail payload to the row shape the cache stores. */
export function movieMetaFromDetails(
  details: TmdbMovieDetails,
): MovieMetaInput {
  return {
    tmdbId: details.id,
    title: details.title,
    releaseDate: details.releaseDate,
    year: details.year,
    runtime: details.runtime,
    genres: uniqueNames(details.genres.map((genre) => genre.name)),
    directors: uniqueNames(details.directors.map((director) => director.name)),
    cast: uniqueNames(
      details.cast.slice(0, MAIN_CAST_LIMIT).map((member) => member.name),
    ),
    country: details.originCountry[0] ?? null,
    rating: details.voteAverage === 0 ? null : details.voteAverage,
    posterPath: details.posterPath,
  };
}

export function createMovieMeta(
  db: Db,
  options: MovieMetaOptions = {},
): MovieMetaStore {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? MOVIE_META_TTL_MS;

  const select = db.prepare(
    'SELECT tmdb_id, title, year, runtime, genres, directors, cast_names, ' +
      'country, rating, poster_path, release_date, fetched_at FROM movie_meta ' +
      'WHERE tmdb_id = ?',
  );
  const upsert = db.prepare(
    'INSERT INTO movie_meta (tmdb_id, title, year, runtime, genres, ' +
      'directors, cast_names, country, rating, poster_path, ' +
      'release_date, fetched_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT (tmdb_id) DO UPDATE SET ' +
      'title = excluded.title, year = excluded.year, ' +
      'runtime = excluded.runtime, genres = excluded.genres, ' +
      'directors = excluded.directors, cast_names = excluded.cast_names, ' +
      'country = excluded.country, rating = excluded.rating, ' +
      'poster_path = excluded.poster_path, ' +
      'release_date = excluded.release_date, fetched_at = excluded.fetched_at',
  );

  function toEntry(row: MovieMetaRow): MovieMeta {
    return {
      tmdbId: row.tmdb_id,
      title: row.title,
      releaseDate: row.release_date,
      year: row.year,
      runtime: row.runtime,
      genres: parseList(row.genres),
      directors: parseList(row.directors),
      cast: parseList(row.cast_names),
      country: row.country,
      rating: row.rating,
      posterPath: row.poster_path,
      fetchedAt: row.fetched_at,
    };
  }

  return {
    get(tmdbId) {
      const row = select.get(tmdbId) as MovieMetaRow | undefined;
      return row ? toEntry(row) : null;
    },

    put(meta) {
      const fetchedAt = now();
      upsert.run(
        meta.tmdbId,
        meta.title,
        meta.year,
        meta.runtime,
        JSON.stringify(meta.genres),
        JSON.stringify(meta.directors),
        JSON.stringify(meta.cast),
        meta.country,
        meta.rating,
        meta.posterPath,
        meta.releaseDate,
        fetchedAt,
      );
      return { ...meta, fetchedAt };
    },

    isFresh(meta) {
      return now() < meta.fetchedAt + ttlMs;
    },
  };
}
