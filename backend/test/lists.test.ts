/**
 * User-defined lists (odd/tasks/movie-lists.md, T1/T2) — the storage layer
 * and then the HTTP API. S1/S3: lists segment the library; a movie can be
 * in several lists. Storage contract: deleting a list keeps every movie
 * (S5: unlisted movies stay visible); deleting a movie cascades its
 * memberships.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp } from '../src/app.js';
import { createTmdb, type FetchLike } from '../src/tmdb.js';
import { createIndexer, type IndexerFetch } from '../src/indexer.js';

const ADMIN_PASSWORD = 'secret123';

const MATRIX = {
  id: 603,
  title: 'The Matrix',
  imdb_id: 'tt0133093',
  overview: 'A hacker learns the truth.',
  poster_path: '/matrix.jpg',
  backdrop_path: null,
  vote_average: 8.2,
  release_date: '1999-03-31',
  original_language: 'en',
  adult: false,
};

let db: Database.Database;
let app: ReturnType<typeof buildApp>;
let cookie: string;

/** TMDB answers the movie fixture; Prowlarr answers an empty search. */
const fetchImpl: FetchLike & IndexerFetch = async (input) => {
  const url = new URL(input);
  const body = url.pathname.startsWith('/3/movie/') ? MATRIX : [];
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};

async function login(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: ADMIN_PASSWORD },
  });
  const setCookie = res.headers['set-cookie'];
  return Array.isArray(setCookie) ? setCookie[0] : (setCookie as string);
}

/** Latch a movie into the library without a download; returns its item id. */
async function addItem(tmdbId: number): Promise<number> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/library/items',
    payload: { tmdbId },
    headers: { cookie },
  });
  return (res.json() as { item: { id: number } }).item.id;
}

beforeEach(async () => {
  db = new Database(':memory:');
  migrate(db);
  app = buildApp({
    auth: createAuth(db, ADMIN_PASSWORD),
    db,
    tmdb: createTmdb({
      baseUrl: 'https://tmdb.test/3',
      apiKey: 'tmdb-key',
      fetch: fetchImpl,
    }),
    indexer: createIndexer({
      baseUrl: 'https://prowlarr.test',
      apiKey: 'prowlarr-key',
      fetch: fetchImpl,
      preferH264: true,
    }),
    defaultProfile: 'auto',
    preferH264: true,
  });
  await app.ready();
  cookie = await login();
});

afterEach(() => {
  db.close();
});

describe('migration v14: lists and item_lists', () => {
  it('creates the tables, stays idempotent and cascades memberships', () => {
    const fresh = new Database(':memory:');
    migrate(fresh);
    migrate(fresh);

    const versions = fresh
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all() as { version: number }[];
    expect(versions.map((row) => row.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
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

describe('lists API', () => {
  it('requires auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/lists' });
    expect(res.statusCode).toBe(401);
  });

  it('creates, lists, renames and deletes lists', async () => {
    const create = async (name: string, status: number) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/lists',
        payload: { name },
        headers: { cookie },
      });
      expect(res.statusCode).toBe(status);
      return res;
    };

    const first = await create('koreanas', 200);
    const list = (first.json() as { list: { id: number; name: string } }).list;
    expect(list).toMatchObject({ id: 1, name: 'koreanas' });

    // A duplicate name is a conflict, not a second list.
    await create('koreanas', 409);
    // A blank or oversized name is rejected and stores nothing.
    await create('   ', 400);
    await create('x'.repeat(101), 400);
    expect(
      db.prepare('SELECT COUNT(*) AS c FROM lists').get(),
    ).toMatchObject({ c: 1 });

    await create('aun no salen', 200);
    const index = await app.inject({
      method: 'GET',
      url: '/api/lists',
      headers: { cookie },
    });
    const { lists } = index.json() as {
      lists: { id: number; name: string; createdAt: number }[];
    };
    expect(lists.map((l) => l.name)).toEqual(['koreanas', 'aun no salen']);
    expect(lists[0].createdAt).toEqual(expect.any(Number));

    // Rename, including onto another list's name.
    const rename = await app.inject({
      method: 'PATCH',
      url: `/api/lists/${list.id}`,
      payload: { name: 'AUN NO SALEN' },
      headers: { cookie },
    });
    expect(rename.statusCode).toBe(200);
    expect(rename.json()).toMatchObject({
      list: { id: list.id, name: 'AUN NO SALEN' },
    });
    const clash = await app.inject({
      method: 'PATCH',
      url: `/api/lists/${list.id}`,
      payload: { name: 'aun no salen' },
      headers: { cookie },
    });
    expect(clash.statusCode).toBe(409);
    const unknown = await app.inject({
      method: 'PATCH',
      url: '/api/lists/999',
      payload: { name: 'later' },
      headers: { cookie },
    });
    expect(unknown.statusCode).toBe(404);

    // Delete is idempotent-404; the stored rows follow.
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/lists/${list.id}`,
      headers: { cookie },
    });
    expect(del.statusCode).toBe(204);
    const gone = await app.inject({
      method: 'DELETE',
      url: `/api/lists/${list.id}`,
      headers: { cookie },
    });
    expect(gone.statusCode).toBe(404);
    expect(
      db.prepare('SELECT name FROM lists ORDER BY id').all(),
    ).toEqual([{ name: 'aun no salen' }]);
  });

  it('toggles membership and carries listIds on every library row', async () => {
    const itemId = await addItem(603);
    const first = await app.inject({
      method: 'POST',
      url: '/api/lists',
      payload: { name: 'koreanas' },
      headers: { cookie },
    });
    const listA = (first.json() as { list: { id: number } }).list.id;
    const second = await app.inject({
      method: 'POST',
      url: '/api/lists',
      payload: { name: 'aun no salen' },
      headers: { cookie },
    });
    const listB = (second.json() as { list: { id: number } }).list.id;

    const itemIds = async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/library/items',
        headers: { cookie },
      });
      const { items } = res.json() as { items: { listIds: number[] }[] };
      return items.find((i) => i.listIds !== undefined)?.listIds;
    };

    // Before any membership the row exists and carries an empty list.
    expect(await itemIds()).toEqual([]);

    // Membership: add twice (idempotent), to both lists (S3).
    const add = async (listId: number, status: number) => {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/lists/${listId}/items/${itemId}`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(status);
    };
    await add(listA, 204);
    await add(listA, 204);
    await add(listB, 204);
    expect(await itemIds()).toEqual([listA, listB]);

    // Unknown list or item is 404 and stores nothing.
    await add(999, 404);
    await app.inject({
      method: 'PUT',
      url: `/api/lists/${listA}/items/999`,
      headers: { cookie },
    }).then((res) => expect(res.statusCode).toBe(404));

    // Removing membership is idempotent and observable.
    const remove = async (listId: number) =>
      app.inject({
        method: 'DELETE',
        url: `/api/lists/${listId}/items/${itemId}`,
        headers: { cookie },
      });
    expect((await remove(listA)).statusCode).toBe(204);
    expect((await remove(listA)).statusCode).toBe(204);
    expect(await itemIds()).toEqual([listB]);

    // S5: deleting a list keeps the movie, unlisted again.
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/lists/${listB}`,
      headers: { cookie },
    });
    expect(del.statusCode).toBe(204);
    expect(await itemIds()).toEqual([]);
    expect(
      db.prepare('SELECT COUNT(*) AS c FROM items').get(),
    ).toMatchObject({ c: 1 });
    expect(
      db.prepare('SELECT COUNT(*) AS c FROM item_lists').get(),
    ).toMatchObject({ c: 0 });
  });
});
