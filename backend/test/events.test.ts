/**
 * Per-item activity log (T17, L51) — the event store and its read route.
 *
 * The store is what the emitters (request, downloads, imports, subtitles)
 * write to, so its contract is tested directly: trimming, the 500-event cap,
 * an unknown item id, the WebSocket broadcast and the read order. The route
 * is exercised through `buildApp` + `app.inject` with the real auth hook.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createIndexer, type IndexerFetch } from '../src/indexer.js';
import { createLibrary, type LibraryStore } from '../src/library.js';
import { createTmdb, type FetchLike } from '../src/tmdb.js';
import {
  createEvents,
  MAX_EVENTS_PER_ITEM,
  MAX_MESSAGE_LENGTH,
  type Events,
} from '../src/events.js';
import type { WsEvent } from '../src/ws.js';

const ADMIN_PASSWORD = 'secret123';
const TMDB_BASE = 'https://tmdb.test/3';
const PROWLARR_BASE = 'https://prowlarr.test';

let db: Database.Database;
let library: LibraryStore;
let events: Events;
let broadcasts: WsEvent[];
let clock: number;
let app: ReturnType<typeof buildApp>;

const emptyFetch: FetchLike & IndexerFetch = async () =>
  new Response('{}', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

async function buildTestApp(withEvents: boolean): Promise<void> {
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  broadcasts = [];
  clock = 1_700_000_000_000;
  events = createEvents({
    db,
    broadcast: (event) => broadcasts.push(event),
    now: () => clock,
  });

  app = buildApp({
    auth: createAuth(db, ADMIN_PASSWORD),
    db,
    tmdb: createTmdb({ baseUrl: TMDB_BASE, apiKey: 'k', fetch: emptyFetch }),
    indexer: createIndexer({
      baseUrl: PROWLARR_BASE,
      apiKey: 'k',
      fetch: emptyFetch,
    }),
    events: withEvents ? events : undefined,
  });
  await app.ready();
}

function item(title = 'Hope'): number {
  const created = library.create({ tmdbId: 603, title, year: 2026 });
  return created.id;
}

async function authedGet(url: string) {
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: ADMIN_PASSWORD },
  });
  const raw = String(login.headers['set-cookie'] ?? '');
  const token = parseCookies(raw).cinema_session;
  return app.inject({
    method: 'GET',
    url,
    headers: { cookie: `cinema_session=${token}` },
  });
}

beforeEach(async () => {
  await buildTestApp(true);
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe('migration v9', () => {
  it('adds item_events and cascades it with its item', () => {
    const fresh = new Database(':memory:');
    migrate(fresh);
    migrate(fresh);

    const versions = fresh
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all() as { version: number }[];
    expect(versions.map((row) => row.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
    ]);

    fresh
      .prepare(
        'INSERT INTO items (tmdb_id, title, created_at, updated_at) ' +
          'VALUES (1, ?, 0, 0)',
      )
      .run('Hope');
    fresh
      .prepare(
        'INSERT INTO item_events (item_id, at, stage, message) ' +
          'VALUES (1, 0, ?, ?)',
      )
      .run('request', 'Requested');
    expect(fresh.prepare('SELECT * FROM item_events').get()).toMatchObject({
      item_id: 1,
      at: 0,
      stage: 'request',
      level: 'info',
      message: 'Requested',
    });

    fresh.prepare('DELETE FROM items WHERE id = 1').run();
    expect(fresh.prepare('SELECT * FROM item_events').all()).toEqual([]);

    fresh.close();
  });
});

describe('createEvents.add', () => {
  it('stores an event and reads it back oldest to newest', () => {
    const id = item();
    events.add(id, 'request', 'Requested');
    clock += 1000;
    events.add(id, 'download', 'Download started', 'warn');

    expect(events.list(id)).toEqual([
      {
        id: 1,
        itemId: id,
        at: 1_700_000_000_000,
        stage: 'request',
        level: 'info',
        message: 'Requested',
      },
      {
        id: 2,
        itemId: id,
        at: 1_700_000_001_000,
        stage: 'download',
        level: 'warn',
        message: 'Download started',
      },
    ]);
  });

  it('trims the message and cuts it to 300 characters', () => {
    const id = item();
    events.add(id, 'subtitles', '   Subtitles: searching   ');
    events.add(id, 'subtitles', 'x'.repeat(500));

    const stored = events.list(id);
    expect(stored[0].message).toBe('Subtitles: searching');
    expect(stored[1].message).toHaveLength(MAX_MESSAGE_LENGTH);
    expect(MAX_MESSAGE_LENGTH).toBe(300);
  });

  it('ignores an unknown item id and broadcasts nothing', () => {
    events.add(999, 'request', 'Requested');
    expect(events.list(999)).toEqual([]);
    expect(broadcasts).toEqual([]);
  });

  it('counts the events of each item separately', () => {
    const first = item('Hope');
    const second = item('Haemoo');
    events.add(first, 'request', 'Requested');
    events.add(second, 'request', 'Requested');

    expect(events.list(first).map((event) => event.message)).toEqual([
      'Requested',
    ]);
    expect(events.list(second).map((event) => event.id)).toEqual([2]);
  });

  it('keeps only the newest 500 events of an item', () => {
    const id = item();
    for (let i = 0; i < MAX_EVENTS_PER_ITEM + 5; i += 1) {
      events.add(id, 'download', `progress ${i}`);
    }

    const stored = events.list(id, MAX_EVENTS_PER_ITEM);
    expect(stored).toHaveLength(MAX_EVENTS_PER_ITEM);
    expect(stored[0].message).toBe('progress 5');
    expect(stored[stored.length - 1].message).toBe(
      `progress ${MAX_EVENTS_PER_ITEM + 4}`,
    );
    expect(MAX_EVENTS_PER_ITEM).toBe(500);
  });

  it('broadcasts item.event with the stored event', () => {
    const id = item();
    events.add(id, 'import', 'Ready to play');

    expect(broadcasts).toEqual([
      {
        type: 'item.event',
        itemId: id,
        event: {
          id: 1,
          itemId: id,
          at: 1_700_000_000_000,
          stage: 'import',
          level: 'info',
          message: 'Ready to play',
        },
      },
    ]);
  });

  it('lists only the newest `limit` events, still oldest to newest', () => {
    const id = item();
    for (let i = 0; i < 10; i += 1) events.add(id, 'download', `e${i}`);

    expect(events.list(id, 3).map((event) => event.message)).toEqual([
      'e7',
      'e8',
      'e9',
    ]);
    expect(events.list(id)).toHaveLength(10);
  });

  it('reads an item without events as an empty list', () => {
    expect(events.list(item())).toEqual([]);
  });
});

describe('GET /api/library/:itemId/events', () => {
  it('rejects a request without a session cookie', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/library/${item()}/events`,
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'unauthorized' });
  });

  it('answers 404 for an unknown item', async () => {
    const res = await authedGet('/api/library/999/events');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('returns the events of the item', async () => {
    const id = item();
    events.add(id, 'request', 'Requested');
    clock += 2000;
    events.add(id, 'download', 'Download complete');

    const res = await authedGet(`/api/library/${id}/events`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      events: [
        {
          id: 1,
          at: 1_700_000_000_000,
          stage: 'request',
          level: 'info',
          message: 'Requested',
        },
        {
          id: 2,
          at: 1_700_000_002_000,
          stage: 'download',
          level: 'info',
          message: 'Download complete',
        },
      ],
    });
  });

  it('answers 503 when the activity log is not wired', async () => {
    await app.close();
    db.close();
    await buildTestApp(false);

    const res = await authedGet(`/api/library/${item()}/events`);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'unavailable' });
  });
});
