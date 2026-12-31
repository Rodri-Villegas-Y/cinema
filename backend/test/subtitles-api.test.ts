/**
 * Internal worker contract (L22) plus the public subtitle endpoints.
 *
 * Every case goes through `buildApp` + `app.inject`, so the tests exercise the
 * real auth hooks, the real migrations and the real conversion pipeline; only
 * the media files themselves are fixtures in a temporary LIBRARY_DIR.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createLibrary, type LibraryStore } from '../src/library.js';
import { parseLanguages } from '../src/subtitle-jobs.js';
import { createEvents, type Events } from '../src/events.js';
import type { WsEvent, WsHub } from '../src/ws.js';

const TOKEN = 'worker-secret-token';
const ADMIN_PASSWORD = 'secret123';
const TMDB_ID = 603;

const SRT = [
  '1',
  '00:00:01,000 --> 00:00:03,000',
  'Hope is a long way from home.',
  '',
  '2',
  '00:00:04,000 --> 00:00:06,000',
  'Segunda línea.',
  '',
].join('\r\n');

let tmp: string;
let libraryDir: string;
let db: Database.Database;
let library: LibraryStore;
let events: WsEvent[];
let hub: WsHub;
let itemEvents: Events;
let app: ReturnType<typeof buildApp>;

function buildTestApp(): void {
  libraryDir = path.join(tmp, 'library');
  fs.mkdirSync(libraryDir, { recursive: true });

  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  events = [];
  hub = {
    size: 0,
    add: () => {},
    remove: () => {},
    broadcast: (event: WsEvent) => events.push(event),
  };

  itemEvents = createEvents({ db });

  app = buildApp({
    auth: createAuth(db, ADMIN_PASSWORD),
    db,
    hub,
    events: itemEvents,
    workerToken: TOKEN,
    libraryDir,
    subtitleLanguages: ['es', 'en'],
  });
}

async function ready(): Promise<void> {
  await app.ready();
}

/** An imported, playable item waiting for its subtitles. */
function pendingItem(overrides: Partial<Record<string, unknown>> = {}) {
  const created = library.create({
    tmdbId: TMDB_ID,
    imdbId: 'tt0133093',
    title: 'Hope',
    year: 2026,
  });
  library.update(created.id, {
    mediaState: 'ready',
    filePath: path.join(libraryDir, 'media', 'movies', 'Hope (2026)', 'm.mp4'),
    mediaReadyAt: Date.now(),
    subtitleState: 'pending',
  });
  for (const [column, value] of Object.entries(overrides)) {
    db.prepare(`UPDATE items SET ${column} = ? WHERE id = ?`).run(
      value as never,
      created.id,
    );
  }
  return library.get(created.id)!;
}

function writeSubtitle(name: string, body: string, dir = 'es'): string {
  const file = path.join(
    libraryDir,
    'media',
    'movies',
    'Hope (2026)',
    dir,
    name,
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}

function claim(
  headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` },
) {
  return app.inject({
    method: 'POST',
    url: '/api/internal/subtitle-jobs/claim',
    headers,
  });
}

function progress(itemId: number, payload: unknown) {
  return app.inject({
    method: 'POST',
    url: `/api/internal/subtitle-jobs/${itemId}/progress`,
    headers: { authorization: `Bearer ${TOKEN}` },
    payload: payload as Record<string, unknown>,
  });
}

function result(itemId: number, payload: unknown) {
  return app.inject({
    method: 'POST',
    url: `/api/internal/subtitle-jobs/${itemId}/result`,
    headers: { authorization: `Bearer ${TOKEN}` },
    payload: payload as Record<string, unknown>,
  });
}

async function sessionCookie(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: ADMIN_PASSWORD },
  });
  const raw = String(res.headers['set-cookie'] ?? '');
  return parseCookies(raw).cinema_session;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-subtitles-api-'));
  buildTestApp();
});

afterEach(async () => {
  await app.close();
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// --- migration -----------------------------------------------------------

describe('migration v5', () => {
  it('adds the subtitles table and the claim timestamp', () => {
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
    expect(
      fresh.prepare('SELECT subtitle_claimed_at FROM items').get(),
    ).toMatchObject({ subtitle_claimed_at: null });

    fresh
      .prepare(
        'INSERT INTO subtitles ' +
          '(item_id, language, path, source, created_at) VALUES (1, ?, ?, ?, 0)',
      )
      .run('es', '/library/a.srt', 'sidecar');
    expect(fresh.prepare('SELECT * FROM subtitles').get()).toMatchObject({
      item_id: 1,
      language: 'es',
      source: 'sidecar',
      auto_generated: 0,
      offset_ms: 0,
    });

    fresh.close();
  });
});

// --- migration v6 --------------------------------------------------------

describe('migration v6', () => {
  it('adds the subtitle retry timestamp to items', () => {
    const fresh = new Database(':memory:');
    migrate(fresh);
    migrate(fresh);

    fresh
      .prepare(
        'INSERT INTO items (tmdb_id, title, created_at, updated_at) ' +
          'VALUES (1, ?, 0, 0)',
      )
      .run('Hope');

    expect(
      fresh.prepare('SELECT subtitle_retry_at FROM items').get(),
    ).toMatchObject({ subtitle_retry_at: null });

    fresh.close();
  });
});

// --- token auth ----------------------------------------------------------

describe('internal auth', () => {
  it('rejects a missing, a wrong and a session-cookie request', async () => {
    const cookie = await sessionCookie();
    expect(cookie).toBeTruthy();

    const responses = await Promise.all([
      claim({}),
      claim({ authorization: `Bearer wrong-token` }),
      claim({ cookie: `cinema_session=${cookie}` }),
      claim({ authorization: `Bearer ${TOKEN}extra` }),
    ]);

    for (const res of responses) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('accepts the bearer token', async () => {
    const res = await claim();
    expect(res.statusCode).toBe(204);
  });
});

// --- claim ---------------------------------------------------------------

describe('parseLanguages', () => {
  it('splits SUBTITLE_LANGUAGES on commas and drops blanks/duplicates', () => {
    expect(parseLanguages('es')).toEqual(['es']);
    expect(parseLanguages('es, en ,es')).toEqual(['es', 'en']);
    expect(parseLanguages('')).toEqual([]);
    expect(parseLanguages(undefined)).toEqual([]);
  });
});

describe('POST /api/internal/subtitle-jobs/claim', () => {
  it('claims the oldest ready+pending item and marks it searching', async () => {
    const item = pendingItem();

    const res = await claim();

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      job: {
        itemId: item.id,
        tmdbId: TMDB_ID,
        imdbId: 'tt0133093',
        originalLanguage: null,
        title: 'Hope',
        year: 2026,
        filePath: item.filePath,
        languages: ['es', 'en'],
      },
    });

    const stored = library.get(item.id)!;
    expect(stored.subtitleState).toBe('searching');
    expect(stored.subtitleClaimedAt).toEqual(expect.any(Number));
  });

  it('answers 204 and claims nothing when the queue is empty', async () => {
    pendingItem({ media_state: 'importing' });
    pendingItem({ subtitle_state: 'ready' });
    pendingItem({ subtitle_state: 'none' });

    const res = await claim();

    expect(res.statusCode).toBe(204);
    expect(res.body).toBe('');
  });

  it('hands each item to exactly one claim', async () => {
    const first = pendingItem();
    const second = pendingItem({ tmdb_id: 604 });

    const responses = await Promise.all([claim(), claim()]);
    const claimed = responses.map((res) =>
      res.statusCode === 200 ? (res.json().job.itemId as number) : null,
    );

    expect(claimed.sort()).toEqual([first.id, second.id].sort());
    expect((await claim()).statusCode).toBe(204);
  });

  it('puts a claim older than 30 minutes back in the queue', async () => {
    const stale = pendingItem({
      subtitle_state: 'searching',
      subtitle_claimed_at: Date.now() - 31 * 60 * 1000,
      updated_at: 1,
    });
    const fresh = pendingItem({ tmdb_id: 604 });

    const res = await claim();

    expect(res.statusCode).toBe(200);
    // The requeued stale item is the oldest one, so it goes first.
    expect(res.json().job.itemId).toBe(stale.id);
    expect(library.get(stale.id)!.subtitleState).toBe('searching');
    expect((await claim()).json().job.itemId).toBe(fresh.id);
  });

  it('leaves a claim younger than 30 minutes alone', async () => {
    const recent = pendingItem({
      subtitle_state: 'syncing',
      subtitle_claimed_at: Date.now() - 5 * 60 * 1000,
    });
    const queued = pendingItem({ tmdb_id: 604 });

    const res = await claim();

    expect(res.json().job.itemId).toBe(queued.id);
    expect(library.get(recent.id)!.subtitleState).toBe('syncing');
  });
});

// --- progress ------------------------------------------------------------

describe('POST /api/internal/subtitle-jobs/:itemId/progress', () => {
  it('stores the stage and broadcasts item.subtitles', async () => {
    const item = pendingItem();
    await claim();

    const res = await progress(item.id, {
      state: 'syncing',
      detail: 'alass 0.9',
    });

    expect(res.statusCode).toBe(204);
    const stored = library.get(item.id)!;
    expect(stored.subtitleState).toBe('syncing');
    expect(stored.subtitleClaimedAt).toEqual(expect.any(Number));
    // `item.changed` (live UI push, L53) is asserted separately.
    expect(events.filter((event) => event.type === 'item.subtitles')).toEqual([
      {
        type: 'item.subtitles',
        itemId: item.id,
        state: 'syncing',
        detail: 'alass 0.9',
      },
    ]);
    expect(events).toContainEqual({
      type: 'item.changed',
      itemId: item.id,
      kind: 'updated',
    });
  });

  it('rejects an unknown state and a terminal state', async () => {
    const item = pendingItem();

    for (const state of ['bogus', 'ready', 'none', '']) {
      const res = await progress(item.id, { state });
      expect(res.statusCode, state).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_request' });
    }
    expect(events).toEqual([]);
    expect(library.get(item.id)!.subtitleState).toBe('pending');
  });

  it('answers 404 for an unknown item', async () => {
    const res = await progress(999, { state: 'searching' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });
});

// --- result --------------------------------------------------------------

describe('POST /api/internal/subtitle-jobs/:itemId/result', () => {
  it('stores the tracks and marks the item ready', async () => {
    const item = pendingItem();
    await claim();
    const es = writeSubtitle('Hope.2026.es.srt', SRT);
    const ko = writeSubtitle('Hope.2026.ko.srt', SRT, 'ko');

    const res = await result(item.id, {
      state: 'ready',
      tracks: [
        { language: 'es', path: es, source: 'opensubtitles' },
        { language: 'ko', path: ko, source: 'generated', autoGenerated: true },
      ],
    });

    expect(res.statusCode).toBe(204);
    const stored = library.get(item.id)!;
    expect(stored.subtitleState).toBe('ready');
    expect(stored.subtitleClaimedAt).toBeNull();

    const tracks = library.listTracks(item.id);
    expect(tracks).toHaveLength(2);
    expect(tracks[0]).toMatchObject({
      language: 'es',
      path: es,
      source: 'opensubtitles',
      autoGenerated: false,
      offsetMs: 0,
    });
    expect(tracks[1]).toMatchObject({
      language: 'ko',
      autoGenerated: true,
      source: 'generated',
    });
  });

  it('replaces the previous tracks of the same source only', async () => {
    const item = pendingItem();
    const first = writeSubtitle('a.es.srt', SRT);
    const second = writeSubtitle('b.es.srt', SRT);
    const sidecar = writeSubtitle('c.es.srt', SRT);

    await result(item.id, {
      state: 'ready',
      tracks: [
        { language: 'es', path: first, source: 'opensubtitles' },
        { language: 'es', path: second, source: 'opensubtitles' },
      ],
    });
    await result(item.id, {
      state: 'ready',
      tracks: [
        { language: 'es', path: sidecar, source: 'sidecar' },
        { language: 'es', path: second, source: 'opensubtitles' },
      ],
    });

    const tracks = library.listTracks(item.id);
    expect(tracks.map((track) => track.path).sort()).toEqual(
      [sidecar, second].sort(),
    );
  });

  it('prunes a track whose file is no longer reported by a final result (L25)', async () => {
    const item = pendingItem();
    const gone = writeSubtitle('gone.es.srt', SRT);
    await result(item.id, {
      state: 'ready',
      tracks: [{ language: 'es', path: gone, source: 'sidecar' }],
    });
    expect(library.listTracks(item.id)).toHaveLength(1);

    // The file was deleted from disk: the next final result reports nothing.
    await result(item.id, { state: 'none', tracks: [] });

    expect(library.listTracks(item.id)).toEqual([]);
  });

  it('keeps the id and the user offset of a track that is still reported (L25)', async () => {
    const item = pendingItem();
    const keep = writeSubtitle('keep.es.srt', SRT);
    await result(item.id, {
      state: 'ready',
      tracks: [{ language: 'es', path: keep, source: 'sidecar' }],
    });
    const before = library.listTracks(item.id)[0];
    library.updateTrackOffset(item.id, before.id, 1500);

    // A later search finds the same file again (now as an opensubtitles one).
    await result(item.id, {
      state: 'ready',
      tracks: [{ language: 'es', path: keep, source: 'opensubtitles' }],
    });

    const after = library.listTracks(item.id);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: before.id,
      offsetMs: 1500,
      source: 'opensubtitles',
    });
  });

  it('does not prune on a failed result or on a retry result (L25)', async () => {
    const item = pendingItem();
    const keep = writeSubtitle('keep2.es.srt', SRT);
    await result(item.id, {
      state: 'ready',
      tracks: [{ language: 'es', path: keep, source: 'sidecar' }],
    });

    await result(item.id, { state: 'failed', error: 'boom', tracks: [] });
    expect(library.listTracks(item.id)).toHaveLength(1);

    await result(item.id, {
      state: 'none',
      tracks: [],
      retryAfterSeconds: 3600,
    });
    expect(library.listTracks(item.id)).toHaveLength(1);
    expect(library.get(item.id)!.subtitleState).toBe('pending');
  });

  it('accepts a result with no tracks and state none', async () => {
    const item = pendingItem();

    const res = await result(item.id, { state: 'none', tracks: [] });

    expect(res.statusCode).toBe(204);
    expect(library.get(item.id)!.subtitleState).toBe('none');
    expect(library.listTracks(item.id)).toEqual([]);
  });

  it('refuses a track path outside LIBRARY_DIR', async () => {
    const item = pendingItem();
    writeSubtitle('inside.srt', SRT);
    const outside = path.join(tmp, 'outside', 'evil.srt');
    fs.mkdirSync(path.dirname(outside), { recursive: true });
    fs.writeFileSync(outside, SRT);

    for (const bad of [
      outside,
      path.join(libraryDir, '..', 'outside', 'evil.srt'),
      '/etc/passwd',
    ]) {
      const res = await result(item.id, {
        state: 'ready',
        tracks: [{ language: 'es', path: bad, source: 'opensubtitles' }],
      });
      expect(res.statusCode, bad).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_path' });
    }

    expect(library.listTracks(item.id)).toEqual([]);
    expect(library.get(item.id)!.subtitleState).toBe('pending');
  });

  it('rejects an invalid state, a bad source and a malformed body', async () => {
    const item = pendingItem();
    const track = writeSubtitle('ok.es.srt', SRT);

    const bodies: unknown[] = [
      { state: 'searching', tracks: [] },
      { state: 'ready', tracks: [{ language: 'es', path: track }] },
      {
        state: 'ready',
        tracks: [{ language: '', path: track, source: 'sidecar' }],
      },
      { state: 'ready', tracks: [{ language: 'es', path: '', source: 'x' }] },
      { state: 'ready' },
    ];
    for (const payload of bodies) {
      const res = await result(item.id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(library.get(item.id)!.subtitleState).toBe('pending');
  });

  it('answers 404 for an unknown item', async () => {
    const res = await result(999, { state: 'none', tracks: [] });
    expect(res.statusCode).toBe(404);
  });
});

// --- retry semantics (L24 rule 7) ---------------------------------------

describe('POST /api/internal/subtitle-jobs/:itemId/result with retryAfterSeconds', () => {
  it('puts the item back in the queue and keeps the tracks', async () => {
    const item = pendingItem();
    await claim();
    const es = writeSubtitle('Hope.2026.es.srt', SRT);
    const before = Date.now();

    const res = await result(item.id, {
      state: 'none',
      tracks: [{ language: 'es', path: es, source: 'opensubtitles' }],
      retryAfterSeconds: 900,
      detail: 'opensubtitles is temporarily unavailable',
    });

    expect(res.statusCode).toBe(204);
    const stored = library.get(item.id)!;
    expect(stored.subtitleState).toBe('pending');
    expect(stored.subtitleClaimedAt).toBeNull();
    expect(stored.subtitleRetryAt).toBeGreaterThanOrEqual(before + 900_000);
    expect(stored.subtitleRetryAt).toBeLessThanOrEqual(Date.now() + 900_000);
    expect(library.listTracks(item.id)).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: 'item.subtitles',
      itemId: item.id,
      state: 'pending',
      detail: 'opensubtitles is temporarily unavailable',
    });
  });

  it('clears a previous error when the job is retried later', async () => {
    const item = pendingItem({ error: 'subtitle_failed' });

    await result(item.id, {
      state: 'failed',
      error: 'boom',
      tracks: [],
      retryAfterSeconds: 900,
    });

    const stored = library.get(item.id)!;
    expect(stored.subtitleState).toBe('pending');
    expect(stored.error).toBeNull();
  });

  it('refuses a retry outside 60 s – 48 h', async () => {
    const item = pendingItem();
    for (const value of [0, 59, 172_801, 1.5, '900']) {
      const res = await result(item.id, {
        state: 'none',
        tracks: [],
        retryAfterSeconds: value,
      });
      expect(res.statusCode, String(value)).toBe(400);
    }
    expect(library.get(item.id)!.subtitleState).toBe('pending');
    expect(library.get(item.id)!.subtitleRetryAt).toBeNull();
  });

  it('accepts the documented bounds', async () => {
    const item = pendingItem();
    for (const value of [60, 172_800]) {
      const res = await result(item.id, {
        state: 'none',
        tracks: [],
        retryAfterSeconds: value,
      });
      expect(res.statusCode, String(value)).toBe(204);
    }
  });

  it('keeps the plain terminal behaviour without a retry delay', async () => {
    const item = pendingItem();

    await result(item.id, { state: 'none', tracks: [] });

    const stored = library.get(item.id)!;
    expect(stored.subtitleState).toBe('none');
    expect(stored.subtitleRetryAt).toBeNull();
  });
});

describe('claim and subtitle_retry_at', () => {
  it('skips an item whose retry moment has not arrived', async () => {
    pendingItem({ subtitle_retry_at: Date.now() + 60_000 });

    const res = await claim();

    expect(res.statusCode).toBe(204);
  });

  it('claims an item whose retry moment passed and clears it', async () => {
    const item = pendingItem({ subtitle_retry_at: Date.now() - 60_000 });

    const res = await claim();

    expect(res.statusCode).toBe(200);
    expect(res.json().job.itemId).toBe(item.id);
    expect(library.get(item.id)!.subtitleRetryAt).toBeNull();
  });

  it('claims items without a retry timestamp', async () => {
    const item = pendingItem();
    const res = await claim();
    expect(res.json().job.itemId).toBe(item.id);
  });
});

// --- public retry route (L24 rule 8) -------------------------------------

describe('POST /api/subtitles/:itemId/retry', () => {
  async function retry(itemId: number, cookie?: string) {
    return app.inject({
      method: 'POST',
      url: `/api/subtitles/${itemId}/retry`,
      headers: cookie ? { cookie: `cinema_session=${cookie}` } : {},
    });
  }

  it('requires a session cookie', async () => {
    const item = pendingItem();
    const res = await retry(item.id);
    expect(res.statusCode).toBe(401);
    expect(library.get(item.id)!.subtitleState).toBe('pending');
  });

  it('moves a finished item back to pending and leaves the tracks alone', async () => {
    const item = pendingItem();
    const es = writeSubtitle('Hope.2026.es.srt', SRT);
    await result(item.id, {
      state: 'none',
      tracks: [{ language: 'es', path: es, source: 'opensubtitles' }],
      retryAfterSeconds: 60,
    });
    library.update(item.id, {
      subtitleState: 'failed',
      error: 'subtitle_failed',
    });

    const res = await retry(item.id, await sessionCookie());

    expect(res.statusCode).toBe(204);
    expect(res.body).toBe('');
    const stored = library.get(item.id)!;
    expect(stored.subtitleState).toBe('pending');
    expect(stored.subtitleRetryAt).toBeNull();
    expect(stored.subtitleClaimedAt).toBeNull();
    expect(stored.error).toBeNull();
    expect(library.listTracks(item.id)).toHaveLength(1);
  });

  it('makes the item claimable again immediately', async () => {
    const item = pendingItem({ subtitle_retry_at: Date.now() + 600_000 });
    await retry(item.id, await sessionCookie());

    const res = await claim();

    expect(res.statusCode).toBe(200);
    expect(res.json().job.itemId).toBe(item.id);
  });

  it('answers 404 for an unknown item', async () => {
    const res = await retry(999, await sessionCookie());
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });
});

// --- public API ----------------------------------------------------------

describe('GET /api/subtitles/:itemId', () => {
  it('requires a session cookie', async () => {
    const item = pendingItem();

    const responses = await Promise.all([
      app.inject({ method: 'GET', url: `/api/subtitles/${item.id}` }),
      app.inject({
        method: 'GET',
        url: `/api/subtitles/${item.id}`,
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
    ]);

    for (const res of responses) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('lists the tracks with their labels and stored offsets', async () => {
    const item = pendingItem();
    const es = writeSubtitle('Hope.2026.es.srt', SRT);
    const ko = writeSubtitle('Hope.2026.ko.srt', SRT, 'ko');
    await result(item.id, {
      state: 'ready',
      tracks: [
        { language: 'es', path: es, source: 'sidecar' },
        { language: 'ko', path: ko, source: 'generated', autoGenerated: true },
      ],
    });

    const res = await app.inject({
      method: 'GET',
      url: `/api/subtitles/${item.id}`,
      headers: { cookie: `cinema_session=${await sessionCookie()}` },
    });

    expect(res.statusCode).toBe(200);
    // The stored offset changes with every PUT: the list must not be cached
    // (an old offset survived Reset on the user's browser, L31).
    expect(res.headers['cache-control']).toBe('no-store');
    const { tracks } = res.json();
    expect(tracks).toHaveLength(2);
    expect(tracks[0]).toEqual({
      id: expect.any(Number),
      language: 'es',
      label: 'Español',
      source: 'sidecar',
      autoGenerated: false,
      offsetMs: 0,
    });
    expect(tracks[1]).toMatchObject({
      language: 'ko',
      label: '한국어',
      autoGenerated: true,
    });
    // The absolute path stays on the server.
    expect(JSON.stringify(tracks)).not.toContain(libraryDir);
  });

  it('answers 404 for an unknown item', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/subtitles/999',
      headers: { cookie: `cinema_session=${await sessionCookie()}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /api/subtitles/:itemId/:trackId.vtt', () => {
  let item: { id: number };
  let trackId: number;
  let cookie: string;

  beforeEach(async () => {
    const created = pendingItem();
    item = created;
    const file = writeSubtitle('Hope.2026.es.srt', SRT);
    await result(created.id, {
      state: 'ready',
      tracks: [{ language: 'es', path: file, source: 'sidecar' }],
    });
    trackId = library.listTracks(created.id)[0].id;
    cookie = await sessionCookie();
  });

  it('serves converted WebVTT without caching', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/subtitles/${item.id}/${trackId}.vtt`,
      headers: { cookie: `cinema_session=${cookie}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/vtt; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.startsWith('WEBVTT\n\n')).toBe(true);
    expect(res.body).toContain('00:00:01.000 --> 00:00:03.000');
    expect(res.body).toContain('Hope is a long way from home.');
    expect(res.body).not.toContain('\r');
  });

  it('applies the stored offset to every cue', async () => {
    await app.inject({
      method: 'PUT',
      url: `/api/subtitles/${item.id}/${trackId}/offset`,
      headers: { cookie: `cinema_session=${cookie}` },
      payload: { offsetMs: 1500 },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/api/subtitles/${item.id}/${trackId}.vtt?v=1500`,
      headers: { cookie: `cinema_session=${cookie}` },
    });

    expect(res.body).toContain('00:00:02.500 --> 00:00:04.500');
    expect(res.body).toContain('00:00:05.500 --> 00:00:07.500');
  });

  it('requires a session and answers 404 for unknown ids', async () => {
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/subtitles/${item.id}/${trackId}.vtt`,
        })
      ).statusCode,
    ).toBe(401);

    const unknownTrack = await app.inject({
      method: 'GET',
      url: `/api/subtitles/${item.id}/9999.vtt`,
      headers: { cookie: `cinema_session=${cookie}` },
    });
    expect(unknownTrack.statusCode).toBe(404);

    const unknownItem = await app.inject({
      method: 'GET',
      url: `/api/subtitles/999/${trackId}.vtt`,
      headers: { cookie: `cinema_session=${cookie}` },
    });
    expect(unknownItem.statusCode).toBe(404);
  });

  it('never serves a track whose path escaped the library root', async () => {
    const outside = path.join(tmp, 'outside', 'evil.srt');
    fs.mkdirSync(path.dirname(outside), { recursive: true });
    fs.writeFileSync(outside, SRT);
    // Simulate a database row written by an older/buggy path: the reader must
    // still refuse to leave LIBRARY_DIR.
    db.prepare('UPDATE subtitles SET path = ? WHERE item_id = ?').run(
      outside,
      item.id,
    );

    const res = await app.inject({
      method: 'GET',
      url: `/api/subtitles/${item.id}/${trackId}.vtt`,
      headers: { cookie: `cinema_session=${cookie}` },
    });

    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('Hope is a long way from home');
  });
});

describe('PUT /api/subtitles/:itemId/:trackId/offset', () => {
  let itemId: number;
  let trackId: number;
  let cookie: string;

  beforeEach(async () => {
    const item = pendingItem();
    itemId = item.id;
    const file = writeSubtitle('Hope.2026.es.srt', SRT);
    await result(itemId, {
      state: 'ready',
      tracks: [{ language: 'es', path: file, source: 'sidecar' }],
    });
    trackId = library.listTracks(itemId)[0].id;
    cookie = await sessionCookie();
  });

  function put(payload: unknown) {
    return app.inject({
      method: 'PUT',
      url: `/api/subtitles/${itemId}/${trackId}/offset`,
      headers: { cookie: `cinema_session=${cookie}` },
      payload: payload as Record<string, unknown>,
    });
  }

  it('stores an offset and answers with the stored value', async () => {
    const res = await put({ offsetMs: -500 });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ offsetMs: -500 });
    expect(library.getTrack(itemId, trackId)!.offsetMs).toBe(-500);
  });

  it('clamps to ±600000 ms', async () => {
    expect((await put({ offsetMs: 10_000_000 })).json()).toEqual({
      offsetMs: 600_000,
    });
    expect((await put({ offsetMs: -10_000_000 })).json()).toEqual({
      offsetMs: -600_000,
    });
  });

  it('rejects a non-integer offset and an unknown track', async () => {
    expect((await put({ offsetMs: 1.5 })).statusCode).toBe(400);
    expect((await put({ offsetMs: 'abc' })).statusCode).toBe(400);
    expect((await put({})).statusCode).toBe(400);

    const unknown = await app.inject({
      method: 'PUT',
      url: `/api/subtitles/${itemId}/9999/offset`,
      headers: { cookie: `cinema_session=${cookie}` },
      payload: { offsetMs: 500 },
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('requires a session cookie', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/subtitles/${itemId}/${trackId}/offset`,
      payload: { offsetMs: 500 },
    });
    expect(res.statusCode).toBe(401);
  });
});

// --- activity log (T17) --------------------------------------------------

describe('subtitle activity log', () => {
  type Line = [string, string, string];

  function lines(itemId: number): Line[] {
    return itemEvents
      .list(itemId)
      .map((event) => [event.stage, event.level, event.message]);
  }

  it('records each progress state with the worker detail', async () => {
    const item = pendingItem();
    await claim();

    await progress(item.id, { state: 'syncing', detail: 'alass 0.9' });
    await progress(item.id, { state: 'translating' });

    expect(lines(item.id)).toEqual([
      ['subtitles', 'info', 'Subtitles: syncing — alass 0.9'],
      ['subtitles', 'info', 'Subtitles: translating'],
    ]);
  });

  it('records a ready result with its tracks and sources', async () => {
    const item = pendingItem();
    const es = writeSubtitle('Hope.2026.es.srt', SRT);
    const ko = writeSubtitle('Hope.2026.ko.srt', SRT, 'ko');

    await result(item.id, {
      state: 'ready',
      tracks: [
        { language: 'es', path: es, source: 'opensubtitles' },
        { language: 'ko', path: ko, source: 'generated', autoGenerated: true },
      ],
    });

    expect(lines(item.id)).toEqual([
      ['subtitles', 'info', 'Subtitles ready: es (opensubtitles), ko (generated)'],
    ]);
  });

  it('warns when the worker found no subtitles, with its detail', async () => {
    const item = pendingItem();

    await result(item.id, {
      state: 'none',
      tracks: [],
      detail: 'no candidates',
    });

    expect(lines(item.id)).toEqual([
      ['subtitles', 'warn', 'No subtitles found — no candidates'],
    ]);
  });

  it('records a failed job as an error', async () => {
    const item = pendingItem();

    await result(item.id, {
      state: 'failed',
      error: 'transcription failed',
      tracks: [],
    });

    expect(lines(item.id)).toEqual([
      ['subtitles', 'error', 'Subtitles failed: transcription failed'],
    ]);
  });

  it('records a requested retry with its delay in minutes', async () => {
    const item = pendingItem();

    await result(item.id, {
      state: 'none',
      tracks: [],
      retryAfterSeconds: 300,
      detail: 'quota exhausted',
    });

    expect(lines(item.id)).toEqual([
      ['subtitles', 'warn', 'Retrying in 5 min — quota exhausted'],
    ]);
  });

  it('never records a path, a token or a quota key', async () => {
    const item = pendingItem();
    const es = writeSubtitle('Hope.2026.es.srt', SRT);

    await progress(item.id, { state: 'searching', detail: 'hash match found' });
    await result(item.id, {
      state: 'ready',
      tracks: [{ language: 'es', path: es, source: 'opensubtitles' }],
    });

    for (const [, , message] of lines(item.id)) {
      expect(message).not.toContain(libraryDir);
      expect(message).not.toContain(TOKEN);
      expect(message).not.toContain('/');
    }
  });
});
