/**
 * User-defined movie lists (odd/tasks/movie-lists.md, T2/S1-S3): the user
 * segments their library into named groups ("koreanas", "AUN NO SALEN").
 *
 * Membership is many-to-many: a movie can be in several lists. Two storage
 * rules come from the specs: deleting a list never deletes movies (they
 * simply show unlisted again, S5), and deleting a movie cascades its
 * memberships (the v14 foreign keys do that). Names are unique — a list is
 * how the user addresses a segment, so two lists with one name would be the
 * same segment under two ids.
 */

import type { Db } from './db.js';

export interface ListEntry {
  id: number;
  name: string;
  /** Epoch ms of when the list was created. */
  createdAt: number;
}

/** Failure codes the routes map onto status codes; the store stores nothing. */
export type ListsErrorCode = 'unknown_list' | 'name_taken';

export class ListsError extends Error {
  constructor(readonly code: ListsErrorCode) {
    super(code);
  }
}

export interface ListsStore {
  /** Every list, oldest first (a stable order for the cards and tests). */
  list(): ListEntry[];
  create(name: string): ListEntry;
  rename(id: number, name: string): ListEntry;
  remove(id: number): void;
  /** Every list id of one movie, ascending; `[]` when it is in no list. */
  listIdsFor(itemId: number): number[];
  /** itemId → its list ids, the one bulk read GET /api/library/items needs. */
  memberships(): Map<number, number[]>;
  addToList(listId: number, itemId: number): void;
  removeFromList(listId: number, itemId: number): void;
}

interface ListRow {
  id: number;
  name: string;
  created_at: number;
}

export interface ListsOptions {
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

export function createLists(db: Db, options: ListsOptions = {}): ListsStore {
  const now = options.now ?? (() => Date.now());

  function read(id: number): ListEntry {
    const row = db
      .prepare('SELECT id, name, created_at FROM lists WHERE id = ?')
      .get(id) as ListRow | undefined;
    if (!row) throw new ListsError('unknown_list');
    return { id: row.id, name: row.name, createdAt: row.created_at };
  }

  function insert(name: string): ListEntry {
    const createdAt = now();
    const result = db
      .prepare('INSERT INTO lists (name, created_at) VALUES (?, ?)')
      .run(name, createdAt);
    return { id: Number(result.lastInsertRowid), name, createdAt };
  }

  return {
    list() {
      const rows = db
        .prepare('SELECT id, name, created_at FROM lists ORDER BY id ASC')
        .all() as ListRow[];
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
      }));
    },

    create(name) {
      const exists = db
        .prepare('SELECT id FROM lists WHERE name = ?')
        .get(name);
      if (exists) throw new ListsError('name_taken');
      return insert(name);
    },

    rename(id, name) {
      read(id);
      const taken = db
        .prepare('SELECT id FROM lists WHERE name = ? AND id <> ?')
        .get(name, id);
      if (taken) throw new ListsError('name_taken');
      db.prepare('UPDATE lists SET name = ? WHERE id = ?').run(name, id);
      return read(id);
    },

    remove(id) {
      read(id);
      // Memberships cascade (v14 FK); the items themselves stay.
      db.prepare('DELETE FROM lists WHERE id = ?').run(id);
    },

    listIdsFor(itemId) {
      const rows = db
        .prepare(
          'SELECT list_id FROM item_lists WHERE item_id = ? ORDER BY list_id ASC',
        )
        .all(itemId) as { list_id: number }[];
      return rows.map((row) => row.list_id);
    },

    memberships() {
      const rows = db
        .prepare('SELECT item_id, list_id FROM item_lists')
        .all() as { item_id: number; list_id: number }[];
      const map = new Map<number, number[]>();
      for (const row of rows) {
        const ids = map.get(row.item_id);
        if (ids) ids.push(row.list_id);
        else map.set(row.item_id, [row.list_id]);
      }
      return map;
    },

    addToList(listId, itemId) {
      read(listId);
      db.prepare(
        'INSERT INTO item_lists (item_id, list_id, created_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT (item_id, list_id) DO NOTHING',
      ).run(itemId, listId, now());
    },

    removeFromList(listId, itemId) {
      read(listId);
      db.prepare(
        'DELETE FROM item_lists WHERE item_id = ? AND list_id = ?',
      ).run(itemId, listId);
    },
  };
}
