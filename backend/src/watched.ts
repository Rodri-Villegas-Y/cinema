/**
 * Watched movies (S19), stored in Cinema — decision L4: "Sólo en Cinema".
 *
 * A TMDB account can hold ratings/watchlists, but that needs a v3 session id
 * the app deliberately does not keep (auth is one admin password, no user
 * accounts, no TMDB login), so the flag is local. It is keyed by the TMDB
 * movie id, not by a library item: a movie can be marked watched from Browse
 * before it is ever downloaded, and the mark survives the item leaving the
 * library (S7 archives the row, deletes the files — the mark is not about
 * either).
 *
 * Marking is idempotent and keeps the *first* timestamp: "when did I watch it"
 * is the interesting fact, and pressing the toggle twice must not rewrite it.
 */

import type { Db } from './db.js';

export interface WatchedEntry {
  tmdbId: number;
  /** Epoch ms of the first time the movie was marked. */
  watchedAt: number;
}

export interface WatchedStore {
  /** Every watched TMDB id, ascending (a stable order for the UI and tests). */
  list(): number[];
  /** Every mark with its timestamp, by ascending TMDB id. */
  entries(): WatchedEntry[];
  /** Mark a movie watched; a repeat keeps the original timestamp. */
  mark(tmdbId: number): WatchedEntry;
  /** Clear the mark; `false` when it was not set (still not an error). */
  unmark(tmdbId: number): boolean;
  isWatched(tmdbId: number): boolean;
}

interface WatchedRow {
  tmdb_id: number;
  watched_at: number;
}

export interface WatchedOptions {
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

export function createWatched(
  db: Db,
  options: WatchedOptions = {},
): WatchedStore {
  const now = options.now ?? (() => Date.now());

  function read(tmdbId: number): WatchedEntry | null {
    const row = db
      .prepare('SELECT tmdb_id, watched_at FROM watched WHERE tmdb_id = ?')
      .get(tmdbId) as WatchedRow | undefined;
    return row ? { tmdbId: row.tmdb_id, watchedAt: row.watched_at } : null;
  }

  return {
    list() {
      const rows = db
        .prepare('SELECT tmdb_id FROM watched ORDER BY tmdb_id ASC')
        .all() as { tmdb_id: number }[];
      return rows.map((row) => row.tmdb_id);
    },

    entries() {
      const rows = db
        .prepare('SELECT tmdb_id, watched_at FROM watched ORDER BY tmdb_id ASC')
        .all() as WatchedRow[];
      return rows.map((row) => ({
        tmdbId: row.tmdb_id,
        watchedAt: row.watched_at,
      }));
    },

    mark(tmdbId) {
      const existing = read(tmdbId);
      if (existing) return existing;
      const watchedAt = now();
      db.prepare(
        'INSERT INTO watched (tmdb_id, watched_at) VALUES (?, ?) ' +
          'ON CONFLICT (tmdb_id) DO NOTHING',
      ).run(tmdbId, watchedAt);
      // A concurrent insert wins the race; the stored row is the answer.
      return read(tmdbId) ?? { tmdbId, watchedAt };
    },

    unmark(tmdbId) {
      const result = db
        .prepare('DELETE FROM watched WHERE tmdb_id = ?')
        .run(tmdbId);
      return result.changes > 0;
    },

    isWatched(tmdbId) {
      return read(tmdbId) !== null;
    },
  };
}
