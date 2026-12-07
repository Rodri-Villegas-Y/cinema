/**
 * User-defined lists (odd/tasks/movie-lists.md, T1/T2) — the storage layer
 * and then the HTTP API. S1/S3: lists segment the library; a movie can be
 * in several lists. Storage contract: deleting a list keeps every movie
 * (S5: unlisted movies stay visible); deleting a movie cascades its
 * memberships.
 */

import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';

describe('migration v14: lists and item_lists', () => {
  it('creates the tables, stays idempotent and cascades memberships', () => {
    const fresh = new Database(':memory:');
    migrate(fresh);
    migrate(fresh);

    const versions = fresh
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all() as { version: number }[];
    expect(versions.map((row) => row.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
    ]);

    const now = 1_700_000_000_000;
    fresh
      .prepare(
        'INSERT INTO items (tmdb_id, title, created_at, updated_at) ' +
          'VALUES (1, ?, ?, ?)',
      )
      .run('Hope', now, now);
    fresh
      .prepare('INSERT INTO lists (name, created_at) VALUES (?, ?)')
      .run('koreanas', now);
    fresh
      .prepare('INSERT INTO item_lists (item_id, list_id, created_at) ' +
        'VALUES (1, 1, ?)')
      .run(now);

    // A movie can be in several lists (S3) and a pair is stored once.
    fresh
      .prepare('INSERT INTO lists (name, created_at) VALUES (?, ?)')
      .run('aun no salen', now);
    fresh
      .prepare('INSERT INTO item_lists (item_id, list_id, created_at) ' +
        'VALUES (1, 2, ?)')
      .run(now);
    expect(() =>
      fresh
        .prepare('INSERT INTO item_lists (item_id, list_id, created_at) ' +
          'VALUES (1, 1, ?)')
        .run(now),
    ).toThrow();
    expect(() =>
      fresh
        .prepare('INSERT INTO lists (name, created_at) VALUES (?, ?)')
        .run('koreanas', now),
    ).toThrow();

    // Deleting a list keeps the movie (S5) and drops only memberships.
    fresh.prepare('DELETE FROM lists WHERE id = 2').run();
    expect(
      fresh.prepare('SELECT COUNT(*) AS c FROM item_lists').get(),
    ).toMatchObject({ c: 1 });
    expect(fresh.prepare('SELECT COUNT(*) AS c FROM items').get()).toMatchObject(
      { c: 1 },
    );

    // Deleting a movie cascades its memberships.
    fresh.prepare('DELETE FROM items WHERE id = 1').run();
    expect(
      fresh.prepare('SELECT COUNT(*) AS c FROM item_lists').get(),
    ).toMatchObject({ c: 0 });

    fresh.close();
  });
});
