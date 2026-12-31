import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import { createLibrary } from '../src/library.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createTmdb, type FetchLike } from '../src/tmdb.js';
import { createIndexer, type IndexerFetch } from '../src/indexer.js';
import type { Downloads, ItemProgress } from '../src/downloads.js';
import { createEvents, type Events } from '../src/events.js';
import type { Storage } from '../src/storage.js';
import { createRemoval } from '../src/removal.js';
import type { TorrentClient } from '../src/torrent.js';

const TMDB_BASE = 'https://tmdb.test/3';
const PROWLARR_BASE = 'https://prowlarr.test';
const TMDB_KEY = 'tmdb-key';
const PROWLARR_KEY = 'prowlarr-key';

const GB = 1024 ** 3;

// --- fixtures ------------------------------------------------------------

const MATRIX_RAW = {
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

const WEB_DL_1080 = {
  title: 'The.Matrix.1999.1080p.WEB-DL.DDP5.1.H.264-GROUP',
  size: 4 * GB,
  seeders: 30,
  leechers: 2,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/1',
  magnetUrl: 'https://prowlarr.test/1/download?apikey=key&link=magnet',
  infoHash: 'aaa111',
  indexer: 'TestIndexer',
};

/** The same movie from an indexer that sends no ids, only a year. */
const MATRIX_1999_LOOKALIKE = {
  title: 'The.Matrix.1999.720p.WEB-DL.x264.AAC-NTb.YTS',
  size: 2 * GB,
  seeders: 12,
  leechers: 1,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/9',
  infoHash: 'eee555',
  indexer: 'TestIndexer',
};

/** A different movie that shares the title: the year has to drop it. */
const MATRIX_2021 = {
  ...WEB_DL_1080,
  title: 'The.Matrix.2021.1080p.WEB-DL.DDP5.1.H.264-GROUP',
  magnetUrl: null,
  infoHash: 'ddd444',
};

const WEB_DL_720 = {
  title: 'The.Matrix.1999.720p.WEB-DL.x264.AAC-NTb',
  size: 2 * GB,
  seeders: 12,
  leechers: 1,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/2',
  infoHash: 'bbb222',
  indexer: 'TestIndexer',
};

/** Dropped by the always-reject rules. */
const CAM = {
  title: 'The.Matrix.1999.HDCAM.x264.AAC-BAD',
  size: GB,
  seeders: 99,
  leechers: 3,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/3',
  infoHash: 'ccc333',
  indexer: 'TestIndexer',
};

/** Dropped because it is not a torrent. */
const USENET = {
  title: 'The.Matrix.1999.1080p.BluRay.x264-SPARKS',
  size: 6 * GB,
  seeders: 40,
  leechers: 0,
  protocol: 'usenet',
  downloadUrl: 'https://prowlarr.test/dl/4',
  infoHash: null,
  indexer: 'TestIndexer',
};

/**
 * T1/S1: live evidence L2 — Prowlarr's The Pirate Bay answers the titles
 * (Spanish, original Korean and English), only YTS answers the IMDb id, so a
 * search without the title variants never reaches a text-only indexer.
 */
const MAN_FROM_NOWHERE_RAW = {
  id: 51608,
  title: 'El hombre sin pasado',
  original_title: '아저씨',
  imdb_id: 'tt1527788',
  overview: 'A quiet pawnshop keeper.',
  poster_path: null,
  backdrop_path: null,
  vote_average: 7.8,
  release_date: '2010-08-04',
  original_language: 'ko',
  adult: false,
};

/** A release only a text-only indexer knows about (no ids at all). */
const MAN_FROM_NOWHERE_TPB = {
  title: 'The Man from Nowhere 2010 1080p BluRay x264-PiRaTeS',
  size: 8 * GB,
  seeders: 6,
  leechers: 1,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/51',
  infoHash: '515151',
  indexer: 'The Pirate Bay',
};

// --- fake upstreams ------------------------------------------------------

interface FakeResponse {
  status?: number;
  body?: unknown;
}

type Responder = (url: URL) => FakeResponse;

function defaultResponder(url: URL): FakeResponse {
  if (url.pathname === '/3/movie/603') return { body: MATRIX_RAW };
  if (url.pathname === '/api/v1/search') {
    return { body: [WEB_DL_720, CAM, USENET, WEB_DL_1080] };
  }
  return { status: 404, body: { status_message: 'not found' } };
}

// --- app harness ---------------------------------------------------------

let db: Database.Database;
let calls: URL[];
let headers: Record<string, string>[];
let respond: Responder;
let downloadsStarted: number[];
let upgradesStarted: number[];
let itemProgress: Map<number, ItemProgress>;
let upgradeProgress: Map<number, ItemProgress>;
let itemEvents: Events;
let hasSpace: boolean;
/** Held to keep an indexer search in flight (concurrent upgrade test). */
let searchHold: Promise<void> | null = null;
let app: ReturnType<typeof buildApp>;
let tmp: string;
let libraryDir: string;
let library: ReturnType<typeof createLibrary>;
let torrentDeletes: { hashes: string | string[]; deleteFiles: boolean }[];

const WORKER_TOKEN = 'worker-token';

async function buildTestApp(): Promise<void> {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-library-api-'));
  libraryDir = path.join(tmp, 'library');
  fs.mkdirSync(path.join(libraryDir, 'media', 'movies'), { recursive: true });
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  calls = [];
  headers = [];
  respond = defaultResponder;
  downloadsStarted = [];
  upgradesStarted = [];
  itemProgress = new Map();
  upgradeProgress = new Map();
  hasSpace = true;
  searchHold = null;
  torrentDeletes = [];

  const fetchImpl: FetchLike & IndexerFetch = async (input, init) => {
    const url = new URL(input);
    calls.push(url);
    headers.push({ ...(init?.headers ?? {}) });
    if (searchHold && url.pathname === '/api/v1/search') await searchHold;
    const { status = 200, body = {} } = respond(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };

  itemEvents = createEvents({ db });

  app = buildApp({
    auth: createAuth(db, 'secret123'),
    db,
    tmdb: createTmdb({
      baseUrl: TMDB_BASE,
      apiKey: TMDB_KEY,
      fetch: fetchImpl,
    }),
    indexer: createIndexer({
      baseUrl: PROWLARR_BASE,
      apiKey: PROWLARR_KEY,
      fetch: fetchImpl,
      preferH264: true,
    }),
    defaultProfile: 'auto',
    preferH264: true,
    events: itemEvents,
    storage: {
      diskUsage: async () => ({
        totalBytes: 0,
        freeBytes: 0,
        usedBytes: 0,
        mediaBytes: 0,
        torrentsBytes: 0,
      }),
      minFreeGb: () => 20,
      hasFreeSpace: async () => hasSpace,
    } satisfies Storage,
    downloads: {
      startDownload: async (itemId: number) => {
        downloadsStarted.push(itemId);
      },
      switchRelease: async () => 'unchanged' as const,
      pollDownloads: async () => {},
      progressFor: (itemId: number) => itemProgress.get(itemId) ?? null,
      startUpgrade: async (itemId: number) => {
        upgradesStarted.push(itemId);
      },
      pollUpgrades: async () => {},
      upgradeProgressFor: (itemId: number) =>
        upgradeProgress.get(itemId) ?? null,
    } satisfies Downloads,
    // T7: the removal service, the subtitle-job queue and the real paths, so
    // the S6/S7 behaviour is exercised end to end.
    libraryDir,
    subtitleLanguages: ['es'],
    workerToken: WORKER_TOKEN,
    removal: createRemoval({
      library,
      libraryDir,
      torrent: {
        async delete(hashes: string | string[], deleteFiles = false) {
          torrentDeletes.push({ hashes, deleteFiles });
        },
      } as unknown as TorrentClient,
    }),
  });
  await app.ready();
}

async function loginCookie(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: 'secret123' },
  });
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie)
    ? setCookie.join('; ')
    : String(setCookie ?? '');
  return parseCookies(raw).cinema_session;
}

async function authedGet(url: string) {
  const token = await loginCookie();
  return app.inject({
    method: 'GET',
    url,
    headers: { cookie: `cinema_session=${token}` },
  });
}

async function authedPost(url: string, payload: unknown) {
  const token = await loginCookie();
  return app.inject({
    method: 'POST',
    url,
    payload: payload as Record<string, unknown>,
    headers: { cookie: `cinema_session=${token}` },
  });
}

async function authedDelete(url: string, payload?: unknown) {
  const token = await loginCookie();
  return app.inject({
    method: 'DELETE',
    url,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    headers: { cookie: `cinema_session=${token}` },
  });
}

function workerPost(url: string, payload?: unknown) {
  return app.inject({
    method: 'POST',
    url,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    headers: { authorization: `Bearer ${WORKER_TOKEN}` },
  });
}

function searchCalls(): URL[] {
  return calls.filter((u) => u.pathname === '/api/v1/search');
}

beforeEach(async () => {
  await buildTestApp();
});

afterEach(async () => {
  await app.close();
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// --- tests ---------------------------------------------------------------

describe('media retry fields (stalled auto-retry S3)', () => {
  it('start empty and round-trip through update', () => {
    const store = createLibrary(db);
    const item = store.create({ tmdbId: 77, title: 'Retry', year: 2001 });

    expect(item.mediaRetryAt).toBeNull();
    expect(item.mediaRetrySince).toBeNull();

    const set = store.update(item.id, {
      mediaRetryAt: 1_700_000_000_000,
      mediaRetrySince: 1_699_999_000_000,
    })!;
    expect(set.mediaRetryAt).toBe(1_700_000_000_000);
    expect(set.mediaRetrySince).toBe(1_699_999_000_000);

    const cleared = store.update(item.id, {
      mediaRetryAt: null,
      mediaRetrySince: null,
    })!;
    expect(cleared.mediaRetryAt).toBeNull();
    expect(cleared.mediaRetrySince).toBeNull();
  });
});

describe('items migration', () => {
  it('adds the items table with its defaults and is idempotent', () => {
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
      .run('Unknown');
    expect(fresh.prepare('SELECT * FROM items').get()).toMatchObject({
      tmdb_id: 1,
      media_type: 'movie',
      media_state: 'requested',
      subtitle_state: 'pending',
      quality_profile: 'auto',
      year: null,
      selected_title: null,
      download_path: null,
      subtitle_retry_at: null,
      poster_path: null,
      archived_at: null,
    });

    fresh.close();
  });
});

describe('library auth', () => {
  it('rejects every library route without a session cookie', async () => {
    const responses = await Promise.all([
      app.inject({
        method: 'GET',
        url: '/api/library/availability?tmdbId=603',
      }),
      app.inject({ method: 'GET', url: '/api/library/items' }),
      app.inject({
        method: 'POST',
        url: '/api/library/items',
        payload: { tmdbId: 603 },
      }),
      app.inject({
        method: 'POST',
        url: '/api/library/request',
        payload: { tmdbId: 603 },
      }),
      app.inject({ method: 'GET', url: '/api/library/releases?tmdbId=603' }),
      app.inject({ method: 'GET', url: '/api/library/7/removal' }),
      app.inject({
        method: 'DELETE',
        url: '/api/library/7',
        payload: { deleteVideo: false },
      }),
    ]);
    for (const res of responses) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized' });
    }
    expect(calls).toHaveLength(0);
  });
});

describe('GET /api/library/availability', () => {
  it('returns ranked candidates for a known movie', async () => {
    const res = await authedGet('/api/library/availability?tmdbId=603');
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.available).toBe(true);
    expect(body.candidates).toHaveLength(2);
    expect(body.candidates[0]).toMatchObject({
      title: WEB_DL_1080.title,
      size: WEB_DL_1080.size,
      seeders: 30,
      indexer: 'TestIndexer',
      infoHash: 'aaa111',
      year: 1999,
      resolution: '1080p',
      source: 'WEB-DL',
      codec: 'H.264',
      audio: 'E-AC3',
      group: 'GROUP',
    });
    expect(typeof body.candidates[0].score).toBe('number');
    expect(body.candidates[1].resolution).toBe('720p');

    const search = searchCalls()[0];
    // The IMDb id leads: it is what Prowlarr's movie search actually
    // supports on indexers such as YTS.
    expect(search.searchParams.get('query')).toBe('imdbid:tt0133093');
    expect(search.searchParams.get('type')).toBe('search');
    expect(search.searchParams.get('categories')).toBe('2000');
    const indexerHeaders = headers[calls.indexOf(search)];
    expect(indexerHeaders['X-Api-Key']).toBe(PROWLARR_KEY);
  });

  it('drops releases whose year belongs to another movie', async () => {
    // Live failure: a "Blade Runner" title search mixed the 1982 film with
    // its 2017 sequel. The year on the item is what separates them.
    respond = (url) =>
      url.pathname === '/api/v1/search'
        ? { body: [MATRIX_1999_LOOKALIKE, MATRIX_2021] }
        : defaultResponder(url);

    const res = await authedGet('/api/library/availability?tmdbId=603');

    expect(res.statusCode).toBe(200);
    expect(
      res.json().candidates.map((c: { title: string }) => c.title),
    ).toEqual([MATRIX_1999_LOOKALIKE.title]);
  });

  it('falls back to the sanitized title when the id search is empty', async () => {
    const search = (url: URL): FakeResponse => {
      if (url.pathname !== '/api/v1/search') return defaultResponder(url);
      const query = url.searchParams.get('query') ?? '';
      if (query.includes(':')) return { body: [] };
      return { body: [WEB_DL_1080] };
    };
    respond = (url) => search(url);

    const res = await authedGet('/api/library/availability?tmdbId=603');
    expect(res.statusCode).toBe(200);
    expect(res.json().candidates).toHaveLength(1);

    const queries = searchCalls().map((u) => u.searchParams.get('query'));
    expect(queries).toEqual(['imdbid:tt0133093', 'tmdbid:603', 'The Matrix']);
  });

  it('searches the original and English titles too (S1)', async () => {
    const english: URL[] = [];
    respond = (url) => {
      if (url.pathname === '/3/movie/51608') {
        // The details call is the localized one; the English title is a
        // second, separately cached call (T1).
        if (url.searchParams.get('language') === 'en-US') {
          english.push(url);
          return { body: { ...MAN_FROM_NOWHERE_RAW, title: 'The Man from Nowhere' } };
        }
        return { body: MAN_FROM_NOWHERE_RAW };
      }
      if (url.pathname === '/api/v1/search') return { body: [] };
      return { status: 404, body: {} };
    };

    const res = await authedGet('/api/library/availability?tmdbId=51608');
    expect(res.statusCode).toBe(200);

    expect(searchCalls().map((u) => u.searchParams.get('query'))).toEqual([
      'imdbid:tt1527788',
      'tmdbid:51608',
      'El hombre sin pasado',
      '아저씨',
      'The Man from Nowhere',
    ]);
    expect(english).toHaveLength(1);
    expect(res.json()).toEqual({ available: false, candidates: [] });
  });

  it('does not repeat a title variant (S1)', async () => {
    respond = (url) => {
      if (url.pathname === '/3/movie/51608') {
        return url.searchParams.get('language') === 'en-US'
          ? { body: { ...MAN_FROM_NOWHERE_RAW, title: 'El hombre sin pasado' } }
          : {
              body: {
                ...MAN_FROM_NOWHERE_RAW,
                original_title: 'El hombre sin pasado',
              },
            };
      }
      if (url.pathname === '/api/v1/search') return { body: [] };
      return { status: 404, body: {} };
    };

    await authedGet('/api/library/availability?tmdbId=51608');

    expect(searchCalls().map((u) => u.searchParams.get('query'))).toEqual([
      'imdbid:tt1527788',
      'tmdbid:51608',
      'El hombre sin pasado',
    ]);
  });

  it('still searches when the English-title lookup fails (S1)', async () => {
    // A Korean-named text hit, i.e. what the surviving variants can prove
    // (L6: a name that is none of the known titles no longer counts).
    const koreanHit = {
      ...MAN_FROM_NOWHERE_TPB,
      title: '아저씨 2010 1080p BluRay x264-PiRaTeS',
      infoHash: '515152',
    };
    respond = (url) => {
      if (url.pathname === '/3/movie/51608') {
        return url.searchParams.get('language') === 'en-US'
          ? { status: 500, body: { status_message: 'boom' } }
          : { body: MAN_FROM_NOWHERE_RAW };
      }
      if (url.pathname === '/api/v1/search') {
        return url.searchParams.get('query') === '아저씨'
          ? { body: [koreanHit] }
          : { body: [] };
      }
      return { status: 404, body: {} };
    };

    const res = await authedGet('/api/library/availability?tmdbId=51608');

    expect(res.statusCode).toBe(200);
    expect(searchCalls().map((u) => u.searchParams.get('query'))).toEqual([
      'imdbid:tt1527788',
      'tmdbid:51608',
      'El hombre sin pasado',
      '아저씨',
    ]);
    // The extra call is an extra term, never a reason to fail the search.
    expect(res.json()).toMatchObject({
      available: true,
      candidates: [{ title: koreanHit.title, indexer: 'The Pirate Bay' }],
    });
  });

  it('reports nothing available when no release survives', async () => {
    respond = (url) =>
      url.pathname === '/api/v1/search'
        ? { body: [CAM, USENET] }
        : defaultResponder(url);

    const res = await authedGet('/api/library/availability?tmdbId=603');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ available: false, candidates: [] });
  });

  it('caches repeated searches until the TTL expires', async () => {
    await authedGet('/api/library/availability?tmdbId=603');
    const afterFirst = calls.length;
    await authedGet('/api/library/availability?tmdbId=603');
    expect(calls.length).toBe(afterFirst);
  });

  it('rejects a missing or invalid tmdbId', async () => {
    for (const url of [
      '/api/library/availability',
      '/api/library/availability?tmdbId=abc',
      '/api/library/availability?tmdbId=0',
    ]) {
      const res = await authedGet(url);
      expect(res.statusCode, url).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_request' });
    }
    expect(calls).toHaveLength(0);
  });
});

describe('createLibrary onChange (L53)', () => {
  it('reports created, updated and deleted items', () => {
    const seen: { itemId: number; kind: string }[] = [];
    const store = createLibrary(db, { onChange: (e) => seen.push(e) });

    const item = store.create({ tmdbId: 1, title: 'A', year: 2000 });
    store.update(item.id, { mediaState: 'ready' });
    store.delete(item.id);

    expect(seen).toEqual([
      { itemId: item.id, kind: 'created' },
      { itemId: item.id, kind: 'updated' },
      { itemId: item.id, kind: 'deleted' },
    ]);
  });

  it('never lets a failing listener break a write', () => {
    const store = createLibrary(db, {
      onChange: () => {
        throw new Error('listener down');
      },
    });
    const item = store.create({ tmdbId: 2, title: 'B', year: 2001 });
    expect(store.update(item.id, { mediaState: 'ready' })?.mediaState).toBe('ready');
  });
});

describe('POST /api/library/request', () => {
  it('does not restart an item that is already ready (L53)', async () => {
    const first = await authedPost('/api/library/request', { tmdbId: 603 });
    const id = first.json().item.id;
    const library = createLibrary(db);
    library.update(id, { mediaState: 'ready', filePath: '/library/media/movies/x/x.mp4' });
    const searchesBefore = searchCalls().length;
    downloadsStarted.length = 0;

    const res = await authedPost('/api/library/request', { tmdbId: 603 });

    expect(res.statusCode).toBe(200);
    expect(res.json().item.mediaState).toBe('ready');
    expect(library.get(id)?.mediaState).toBe('ready');
    expect(searchCalls().length).toBe(searchesBefore);
    expect(downloadsStarted).toEqual([]);
  });

  it('persists the item and its selected release', async () => {
    const res = await authedPost('/api/library/request', { tmdbId: 603 });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.item).toMatchObject({
      tmdbId: 603,
      title: 'The Matrix',
      year: 1999,
      mediaType: 'movie',
      mediaState: 'searching',
      subtitleState: 'pending',
      qualityProfile: 'auto',
      selectedTitle: WEB_DL_1080.title,
      selectedInfoHash: 'aaa111',
      selectedQuality: '1080p WEB-DL H.264',
    });
    expect(body.selected).toMatchObject({
      infoHash: 'aaa111',
      resolution: '1080p',
      source: 'WEB-DL',
      codec: 'H.264',
    });

    const stored = db
      .prepare('SELECT * FROM items WHERE tmdb_id = ?')
      .all(603) as Record<string, unknown>[];
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      title: 'The Matrix',
      // Filled at request time so the indexer can search by IMDb id (YTS has
      // no tmdbId search type) and so later attempts keep it.
      imdb_id: 'tt0133093',
      selected_magnet_url: WEB_DL_1080.magnetUrl,
      year: 1999,
      media_state: 'searching',
      subtitle_state: 'pending',
      quality_profile: 'auto',
      selected_info_hash: 'aaa111',
      selected_quality: '1080p WEB-DL H.264',
      file_path: null,
    });
  });

  it('enqueues the download once a release is selected', async () => {
    const res = await authedPost('/api/library/request', { tmdbId: 603 });
    expect(res.statusCode).toBe(200);
    expect(downloadsStarted).toEqual([res.json().item.id]);
  });

  it('does not enqueue a download when nothing was found', async () => {
    respond = (url) =>
      url.pathname === '/api/v1/search'
        ? { body: [CAM] }
        : defaultResponder(url);

    const res = await authedPost('/api/library/request', { tmdbId: 603 });
    expect(res.statusCode).toBe(200);
    expect(downloadsStarted).toEqual([]);
  });

  it('lists persisted items for the library screen', async () => {
    await authedPost('/api/library/request', { tmdbId: 603 });

    const res = await authedGet('/api/library/items');
    expect(res.statusCode).toBe(200);
    const items = res.json().items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      tmdbId: 603,
      title: 'The Matrix',
      mediaState: 'searching',
      selectedInfoHash: 'aaa111',
    });
  });

  it('reuses the existing item when the same movie is requested twice', async () => {
    await authedPost('/api/library/request', { tmdbId: 603 });
    await authedPost('/api/library/request', { tmdbId: 603 });

    const res = await authedGet('/api/library/items');
    expect(res.json().items).toHaveLength(1);
  });

  it('honours the requested quality profile', async () => {
    const res = await authedPost('/api/library/request', {
      tmdbId: 603,
      qualityProfile: 'minimal',
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.item.qualityProfile).toBe('minimal');
    expect(body.item.selectedQuality).toBe('720p WEB-DL H.264');
  });

  it('marks the item no-torrent-found when nothing is available', async () => {
    respond = (url) =>
      url.pathname === '/api/v1/search'
        ? { body: [CAM] }
        : defaultResponder(url);

    const res = await authedPost('/api/library/request', { tmdbId: 603 });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.selected).toBeUndefined();
    expect(body.item.mediaState).toBe('no-torrent-found');
    expect(body.item.selectedTitle).toBeNull();
    expect(body.item.selectedInfoHash).toBeNull();
  });

  it('rejects an invalid body', async () => {
    for (const payload of [
      {},
      { tmdbId: 'abc' },
      { tmdbId: 603, qualityProfile: 'ultra' },
    ]) {
      const res = await authedPost('/api/library/request', payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_request' });
    }
  });

  it('maps an indexer failure to 502', async () => {
    respond = (url) =>
      url.pathname === '/api/v1/search'
        ? { status: 500, body: { message: 'boom' } }
        : defaultResponder(url);

    const res = await authedPost('/api/library/request', { tmdbId: 603 });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'upstream' });

    const stored = db
      .prepare('SELECT media_state, error FROM items WHERE tmdb_id = ?')
      .all(603) as Record<string, unknown>[];
    expect(stored).toEqual([
      { media_state: 'failed', error: 'indexer_unavailable' },
    ]);
  });
});

describe('item events (T17)', () => {
  type Line = [string, string, string];

  function lines(itemId: number): Line[] {
    return itemEvents
      .list(itemId)
      .map((event) => [event.stage, event.level, event.message]);
  }

  it('records the request and the release it picked', async () => {
    const res = await authedPost('/api/library/request', { tmdbId: 603 });
    const itemId = res.json().item.id;

    expect(lines(itemId)).toEqual([
      ['request', 'info', 'Requested'],
      [
        'request',
        'info',
        `Release picked: ${WEB_DL_1080.title} (1080p WEB-DL H.264)`,
      ],
    ]);
  });

  it('a manual request starts a fresh automatic-retry window (S7)', async () => {
    const first = await authedPost('/api/library/request', { tmdbId: 603 });
    const itemId = first.json().item.id as number;
    db.prepare(
      "UPDATE items SET media_state = 'stalled', error = 'stalled', " +
        'media_retry_at = 111, media_retry_since = 222 WHERE id = ?',
    ).run(itemId);

    const again = await authedPost('/api/library/request', { tmdbId: 603 });

    expect(again.statusCode).toBe(200);
    const row = db
      .prepare('SELECT media_retry_at, media_retry_since FROM items WHERE id = ?')
      .get(itemId) as { media_retry_at: number | null; media_retry_since: number | null };
    expect(row).toEqual({ media_retry_at: null, media_retry_since: null });
  });

  it('records a re-request of the same movie', async () => {
    const first = await authedPost('/api/library/request', { tmdbId: 603 });
    await authedPost('/api/library/request', { tmdbId: 603 });

    expect(lines(first.json().item.id)).toEqual([
      ['request', 'info', 'Requested'],
      [
        'request',
        'info',
        `Release picked: ${WEB_DL_1080.title} (1080p WEB-DL H.264)`,
      ],
      ['request', 'info', 'Requested again'],
      [
        'request',
        'info',
        `Release picked: ${WEB_DL_1080.title} (1080p WEB-DL H.264)`,
      ],
    ]);
  });

  it('warns when no release matched', async () => {
    respond = (url) =>
      url.pathname === '/api/v1/search'
        ? { body: [CAM] }
        : defaultResponder(url);

    const res = await authedPost('/api/library/request', { tmdbId: 603 });

    expect(lines(res.json().item.id)).toEqual([
      ['request', 'info', 'Requested'],
      ['request', 'warn', 'No release found'],
    ]);
  });

  it('warns when the disk is below the free-space guard', async () => {
    const first = await authedPost('/api/library/request', { tmdbId: 603 });
    const itemId = first.json().item.id;

    hasSpace = false;
    const res = await authedPost('/api/library/request', { tmdbId: 603 });

    expect(res.statusCode).toBe(507);
    expect(lines(itemId).slice(-1)).toEqual([
      ['request', 'warn', 'Not enough free space'],
    ]);
  });

  it('never records a magnet url or an api key', async () => {
    const res = await authedPost('/api/library/request', { tmdbId: 603 });
    const messages = itemEvents.list(res.json().item.id).map((e) => e.message);

    for (const message of messages) {
      expect(message).not.toContain('magnet:');
      expect(message).not.toContain(PROWLARR_KEY);
      expect(message).not.toContain(TMDB_KEY);
      expect(message).not.toContain('http');
    }
  });
});

describe('library posters (S5)', () => {
  /** An item stored before the `poster_path` migration: no poster at all. */
  function legacyItem(tmdbId = 603): number {
    const result = db
      .prepare(
        'INSERT INTO items (tmdb_id, title, year, media_state, ' +
          'subtitle_state, created_at, updated_at) ' +
          "VALUES (?, 'The Matrix', 1999, 'ready', 'ready', 0, 0)",
      )
      .run(tmdbId);
    return Number(result.lastInsertRowid);
  }

  function storedPoster(itemId: number): string | null {
    const row = db
      .prepare('SELECT poster_path FROM items WHERE id = ?')
      .get(itemId) as { poster_path: string | null } | undefined;
    return row?.poster_path ?? null;
  }

  it('stores the TMDB poster when the movie is requested', async () => {
    const res = await authedPost('/api/library/request', { tmdbId: 603 });
    expect(res.statusCode).toBe(200);
    expect(res.json().item.posterPath).toBe('/matrix.jpg');

    const stored = db
      .prepare('SELECT poster_path FROM items WHERE tmdb_id = ?')
      .all(603);
    expect(stored).toEqual([{ poster_path: '/matrix.jpg' }]);
  });

  it('lists the poster of every item', async () => {
    await authedPost('/api/library/request', { tmdbId: 603 });

    const res = await authedGet('/api/library/items');
    expect(res.statusCode).toBe(200);
    expect(res.json().items[0].posterPath).toBe('/matrix.jpg');
  });

  it('backfills a legacy item without a poster from TMDB', async () => {
    const itemId = legacyItem();
    expect(storedPoster(itemId)).toBeNull();

    const res = await authedGet('/api/library/items');

    expect(res.statusCode).toBe(200);
    expect(res.json().items[0].posterPath).toBe('/matrix.jpg');
    // Persisted: the next list does not need another upstream call.
    expect(storedPoster(itemId)).toBe('/matrix.jpg');

    const callsAfterFirst = calls.length;
    await authedGet('/api/library/items');
    expect(calls.length).toBe(callsAfterFirst);
  });

  it('still lists the library when a backfill lookup fails', async () => {
    legacyItem();
    respond = (url) =>
      url.pathname === '/3/movie/603'
        ? { status: 500, body: { status_message: 'boom' } }
        : defaultResponder(url);

    const res = await authedGet('/api/library/items');

    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(1);
    expect(res.json().items[0]).toMatchObject({
      tmdbId: 603,
      title: 'The Matrix',
      posterPath: null,
    });
  });
});

describe('download progress over REST (S2)', () => {
  type ItemPayload = Record<string, unknown>;

  function items(response: {
    json: () => { items: ItemPayload[] };
  }): ItemPayload[] {
    return response.json().items;
  }

  it('exposes the latest progress of a downloading item', async () => {
    const first = await authedPost('/api/library/request', { tmdbId: 603 });
    const itemId = first.json().item.id;
    createLibrary(db).update(itemId, { mediaState: 'downloading' });
    itemProgress.set(itemId, {
      fraction: 0.62,
      downloadedBytes: 1_400_000_000,
      totalBytes: 2_300_000_000,
      etaSeconds: 360,
    });

    const res = await authedGet('/api/library/items');

    expect(res.statusCode).toBe(200);
    expect(items(res)[0].progress).toEqual({
      fraction: 0.62,
      downloadedBytes: 1_400_000_000,
      totalBytes: 2_300_000_000,
      etaSeconds: 360,
    });
  });

  it('reports null progress for items that are not downloading', async () => {
    const first = await authedPost('/api/library/request', { tmdbId: 603 });
    const itemId = first.json().item.id;
    itemProgress.set(itemId, {
      fraction: 0.62,
      downloadedBytes: 1_400_000_000,
      totalBytes: 2_300_000_000,
      etaSeconds: 360,
    });

    // The request left the item in `searching`.
    const searching = await authedGet('/api/library/items');
    expect(items(searching)[0].progress).toBeNull();

    createLibrary(db).update(itemId, { mediaState: 'ready' });
    const ready = await authedGet('/api/library/items');
    expect(items(ready)[0].progress).toBeNull();
  });

  it('reports null progress when the downloader has no measurement yet', async () => {
    const first = await authedPost('/api/library/request', { tmdbId: 603 });
    createLibrary(db).update(first.json().item.id, {
      mediaState: 'downloading',
    });

    const res = await authedGet('/api/library/items');

    expect(items(res)[0].progress).toBeNull();
  });

  it('never sends a magnet url with the item payload', async () => {
    const res = await authedPost('/api/library/request', { tmdbId: 603 });
    const payload = JSON.stringify(res.json());
    expect(payload).not.toContain('magnet:');
  });
});

// --- T7: library membership independent of download (S6) ------------------

/** A ready item with a video and two subtitle tracks inside its folder. */
function readyItemWithTracks() {
  const dir = path.join(libraryDir, 'media', 'movies', 'The Matrix (1999)');
  fs.mkdirSync(dir, { recursive: true });
  const video = path.join(dir, 'The Matrix (1999).mkv');
  fs.writeFileSync(video, 'video-bytes');
  const created = library.create({
    tmdbId: 603,
    imdbId: 'tt0133093',
    title: 'The Matrix',
    year: 1999,
  });
  library.update(created.id, {
    mediaState: 'ready',
    subtitleState: 'ready',
    filePath: video,
    selectedInfoHash: 'aaa111',
    selectedTitle: WEB_DL_1080.title,
    selectedQuality: '1080p',
  });
  const downloaded = path.join(dir, 'The Matrix (1999).es.srt');
  const ai = path.join(dir, 'The Matrix (1999).es.ai.srt');
  fs.writeFileSync(downloaded, 'downloaded');
  fs.writeFileSync(ai, 'ai');
  const tracks = library.insertTracks(created.id, [
    { language: 'es', path: downloaded, source: 'opensubtitles' },
    { language: 'es', path: ai, source: 'generated', autoGenerated: true },
  ]);
  return {
    item: library.get(created.id)!,
    dir,
    video,
    downloaded,
    ai,
    tracks,
  };
}

function items(res: { json: () => { items: LibraryItem[] } }) {
  return res.json().items;
}

describe('POST /api/library/items (S6)', () => {
  it('adds a movie to the library without searching or downloading it', async () => {
    const res = await authedPost('/api/library/items', { tmdbId: 603 });

    expect(res.statusCode).toBe(200);
    expect(res.json().item).toMatchObject({
      tmdbId: 603,
      title: 'The Matrix',
      year: 1999,
      imdbId: 'tt0133093',
      posterPath: '/matrix.jpg',
      mediaState: 'not-downloaded',
      subtitleState: 'none',
      progress: null,
    });
    // Nothing was searched and nothing was queued for download.
    expect(searchCalls()).toEqual([]);
    expect(downloadsStarted).toEqual([]);

    const listed = await authedGet('/api/library/items');
    expect(items(listed).map((item) => item.tmdbId)).toEqual([603]);
  });

  it('is a no-op for a movie that is already in the library', async () => {
    const first = await authedPost('/api/library/items', { tmdbId: 603 });
    const second = await authedPost('/api/library/items', { tmdbId: 603 });

    expect(second.statusCode).toBe(200);
    expect(second.json().item.id).toBe(first.json().item.id);
    expect(second.json().item.mediaState).toBe('not-downloaded');
    // One TMDB lookup in total: a repeated add is not a new request either.
    expect(calls.filter((u) => u.pathname === '/3/movie/603')).toHaveLength(1);
    expect(searchCalls()).toEqual([]);
  });

  it('rejects an invalid body', async () => {
    for (const payload of [{}, { tmdbId: 0 }, { tmdbId: 'abc' }]) {
      const res = await authedPost('/api/library/items', payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_request' });
    }
  });

  it('downloads a not-downloaded item through the normal request path', async () => {
    const added = await authedPost('/api/library/items', { tmdbId: 603 });
    const itemId = added.json().item.id;

    const res = await authedPost('/api/library/request', { tmdbId: 603 });

    expect(res.statusCode).toBe(200);
    expect(res.json().item.id).toBe(itemId);
    expect(res.json().item).toMatchObject({
      mediaState: 'searching',
      selectedInfoHash: 'aaa111',
    });
    expect(downloadsStarted).toEqual([itemId]);
  });
});

// --- T7: remove choosing what to delete (S7) ------------------------------

describe('DELETE /api/library/:itemId (S7)', () => {
  it('deletes everything when no options are sent (T15 unchanged)', async () => {
    const { item, dir } = readyItemWithTracks();

    const res = await authedDelete(`/api/library/${item.id}`);

    expect(res.statusCode).toBe(204);
    expect(fs.existsSync(dir)).toBe(false);
    expect(torrentDeletes).toEqual([{ hashes: 'aaa111', deleteFiles: true }]);
    expect(library.get(item.id)).toBeNull();
  });

  it('keeps the AI subtitles and archives the item', async () => {
    const { item, dir, video, downloaded, ai, tracks } = readyItemWithTracks();

    const res = await authedDelete(`/api/library/${item.id}`, {
      deleteVideo: true,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().removal).toEqual({
      archived: true,
      deletedVideo: true,
      deletedTrackIds: [tracks[0].id],
      keptTrackIds: [tracks[1].id],
    });
    // Exactly the selected files are gone, the AI track stays on disk.
    expect(fs.existsSync(video)).toBe(false);
    expect(fs.existsSync(downloaded)).toBe(false);
    expect(fs.existsSync(ai)).toBe(true);
    expect(fs.existsSync(dir)).toBe(true);
    expect(torrentDeletes).toEqual([{ hashes: 'aaa111', deleteFiles: true }]);

    // The row survives archived, and the kept track is marked as kept.
    const archived = library.get(item.id)!;
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.mediaState).toBe('not-downloaded');
    expect(library.listTracks(item.id)).toEqual([
      expect.objectContaining({ id: tracks[1].id, kept: true }),
    ]);

    // It is gone from the Library listing.
    const listed = await authedGet('/api/library/items');
    expect(items(listed)).toEqual([]);

    // The activity log says what happened.
    const log = await authedGet(`/api/library/${item.id}/events`);
    expect(log.json().events.at(-1).message).toContain(
      'Removed from the library',
    );
  });

  it('keeps the video when only the subtitles are deleted', async () => {
    const { item, video } = readyItemWithTracks();

    const res = await authedDelete(`/api/library/${item.id}`, {
      deleteVideo: false,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: true,
    });

    expect(res.statusCode).toBe(200);
    expect(fs.existsSync(video)).toBe(true);
    expect(torrentDeletes).toEqual([]);
    expect(library.get(item.id)!.mediaState).toBe('ready');
    expect(library.get(item.id)!.archivedAt).not.toBeNull();
    expect(library.listTracks(item.id)).toEqual([]);
  });

  it('rejects a subtitle path outside the library without touching anything', async () => {
    const { item, video, tracks } = readyItemWithTracks();
    library.insertTracks(item.id, [
      {
        language: 'es',
        path: path.join(tmp, 'outside', 'evil.srt'),
        source: 'opensubtitles',
      },
    ]);
    const outside = path.join(tmp, 'outside', 'evil.srt');
    fs.mkdirSync(path.dirname(outside), { recursive: true });
    fs.writeFileSync(outside, 'x');

    const res = await authedDelete(`/api/library/${item.id}`, {
      deleteVideo: true,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_path' });
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.existsSync(video)).toBe(true);
    expect(torrentDeletes).toEqual([]);
    expect(library.get(item.id)!.archivedAt).toBeNull();
    expect(library.listTracks(item.id)).toHaveLength(tracks.length + 1);
  });

  it('answers 404 for an unknown item', async () => {
    const res = await authedDelete('/api/library/999', { deleteVideo: true });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });
});

describe('GET /api/library/:itemId/removal (S7)', () => {
  it('sends the sizes and the two subtitle groups', async () => {
    const { item, video, downloaded, ai } = readyItemWithTracks();

    const res = await authedGet(`/api/library/${item.id}/removal`);

    expect(res.statusCode).toBe(200);
    const preview = res.json().preview;
    expect(preview.video).toEqual({
      sizeBytes: fs.statSync(video).size,
    });
    expect(preview.tracks).toEqual([
      expect.objectContaining({
        language: 'es',
        source: 'opensubtitles',
        kind: 'downloaded',
        sizeBytes: fs.statSync(downloaded).size,
      }),
      expect.objectContaining({
        language: 'es',
        source: 'generated',
        autoGenerated: true,
        kind: 'ai',
        sizeBytes: fs.statSync(ai).size,
      }),
    ]);
    // Absolute paths never leave the backend.
    expect(JSON.stringify(preview)).not.toContain(libraryDir);
  });

  it('answers 404 for an unknown item', async () => {
    const res = await authedGet('/api/library/999/removal');
    expect(res.statusCode).toBe(404);
  });
});

describe('re-adding a movie that left the library (S7)', () => {
  async function archiveKeepingAi(): Promise<{ itemId: number; ai: string }> {
    const { item, ai } = readyItemWithTracks();
    const res = await authedDelete(`/api/library/${item.id}`, {
      deleteVideo: true,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });
    expect(res.statusCode).toBe(200);
    return { itemId: item.id, ai };
  }

  it('revives the archived item through the library add', async () => {
    const { itemId, ai } = await archiveKeepingAi();

    const res = await authedPost('/api/library/items', { tmdbId: 603 });

    expect(res.statusCode).toBe(200);
    expect(res.json().item.id).toBe(itemId);
    expect(res.json().item.archivedAt).toBeNull();
    // Nothing else was reset: it comes back as a library-only item.
    expect(res.json().item.mediaState).toBe('not-downloaded');
    expect(searchCalls()).toEqual([]);

    const listed = await authedGet('/api/library/items');
    expect(items(listed).map((item) => item.tmdbId)).toEqual([603]);
    // The kept track is still there for the next playback.
    expect(library.listTracks(itemId)).toEqual([
      expect.objectContaining({ path: ai, kept: true }),
    ]);
  });

  it('revives the archived item through a download request', async () => {
    const { itemId, ai } = await archiveKeepingAi();

    const res = await authedPost('/api/library/request', { tmdbId: 603 });

    expect(res.statusCode).toBe(200);
    expect(res.json().item.id).toBe(itemId);
    expect(res.json().item).toMatchObject({
      archivedAt: null,
      mediaState: 'searching',
      selectedInfoHash: 'aaa111',
    });
    expect(downloadsStarted).toEqual([itemId]);
    expect(library.listTracks(itemId)).toEqual([
      expect.objectContaining({ path: ai, kept: true }),
    ]);
  });
});

describe('subtitle jobs and archived items (S7)', () => {
  it('never hands an archived item to the worker', async () => {
    const { item, video } = readyItemWithTracks();
    // Ready + pending is exactly what the queue looks for.
    library.update(item.id, { subtitleState: 'pending' });
    await authedDelete(`/api/library/${item.id}`, {
      deleteVideo: false,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });
    expect(fs.existsSync(video)).toBe(true);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'ready',
      subtitleState: 'pending',
    });

    const claim = await workerPost('/api/internal/subtitle-jobs/claim');

    expect(claim.statusCode).toBe(204);
  });

  it('does not regenerate a kept language after the movie comes back', async () => {
    const { item, ai } = readyItemWithTracks();
    library.update(item.id, { subtitleState: 'pending' });
    await authedDelete(`/api/library/${item.id}`, {
      deleteVideo: false,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });
    await authedPost('/api/library/items', { tmdbId: 603 });

    // The only target language is already covered by the kept track.
    const claim = await workerPost('/api/internal/subtitle-jobs/claim');

    expect(claim.statusCode).toBe(204);
    expect(library.get(item.id)!.subtitleState).toBe('ready');
    expect(library.listTracks(item.id)).toEqual([
      expect.objectContaining({ path: ai, kept: true }),
    ]);
  });

  it('keeps a kept track when a later result does not report it', async () => {
    const { item, ai } = readyItemWithTracks();
    library.update(item.id, { subtitleState: 'pending' });
    await authedDelete(`/api/library/${item.id}`, {
      deleteVideo: false,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });
    await authedPost('/api/library/items', { tmdbId: 603 });
    // Pretend the download brought the movie back with a subtitle job.
    library.update(item.id, { mediaState: 'ready', subtitleState: 'pending' });

    const result = await workerPost(
      `/api/internal/subtitle-jobs/${item.id}/result`,
      { state: 'none', tracks: [] },
    );

    expect(result.statusCode).toBe(204);
    expect(library.listTracks(item.id)).toEqual([
      expect.objectContaining({ path: ai, kept: true }),
    ]);
  });
});

// --- T9: watched, stored locally (S19) -------------------------------------

describe('watched movies (S19)', () => {
  it('marks, lists and unmarks a movie', async () => {
    const empty = await authedGet('/api/library/watched');
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ tmdbIds: [] });

    const marked = await authedPost('/api/library/watched', { tmdbId: 603 });
    expect(marked.statusCode).toBe(200);
    expect(marked.json()).toMatchObject({ tmdbId: 603 });
    expect(typeof marked.json().watchedAt).toBe('number');

    const listed = await authedGet('/api/library/watched');
    expect(listed.json()).toEqual({ tmdbIds: [603] });

    const unmarked = await authedDelete('/api/library/watched/603');
    expect(unmarked.statusCode).toBe(204);
    expect((await authedGet('/api/library/watched')).json()).toEqual({
      tmdbIds: [],
    });
  });

  it('is idempotent in both directions', async () => {
    const first = await authedPost('/api/library/watched', { tmdbId: 603 });
    const second = await authedPost('/api/library/watched', { tmdbId: 603 });

    expect(second.statusCode).toBe(200);
    // The first viewing is the one that counts: no duplicate row, no rewrite.
    expect(second.json()).toEqual(first.json());
    expect((await authedGet('/api/library/watched')).json()).toEqual({
      tmdbIds: [603],
    });

    await authedDelete('/api/library/watched/603');
    const again = await authedDelete('/api/library/watched/603');
    expect(again.statusCode).toBe(204);
  });

  it('keeps a movie watched after it left the library', async () => {
    const { item } = readyItemWithTracks();
    await authedPost('/api/library/watched', { tmdbId: 603 });

    const removed = await authedDelete(`/api/library/${item.id}`);
    expect(removed.statusCode).toBe(204);
    expect(library.get(item.id)).toBeNull();

    // Watched lives on its own, keyed by the TMDB movie: it never depends on
    // the library row.
    expect((await authedGet('/api/library/watched')).json()).toEqual({
      tmdbIds: [603],
    });
  });

  it('marks a movie that was never in the library', async () => {
    const res = await authedPost('/api/library/watched', { tmdbId: 550 });

    expect(res.statusCode).toBe(200);
    expect((await authedGet('/api/library/watched')).json()).toEqual({
      tmdbIds: [550],
    });
    expect(library.list()).toEqual([]);
  });

  it('rejects an invalid tmdb id', async () => {
    for (const payload of [{}, { tmdbId: 0 }, { tmdbId: 'abc' }]) {
      const res = await authedPost('/api/library/watched', payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_request' });
    }
    const bad = await authedDelete('/api/library/watched/abc');
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'invalid_request' });
  });

  it('rejects every watched route without a session cookie', async () => {
    const responses = await Promise.all([
      app.inject({ method: 'GET', url: '/api/library/watched' }),
      app.inject({
        method: 'POST',
        url: '/api/library/watched',
        payload: { tmdbId: 603 },
      }),
      app.inject({ method: 'DELETE', url: '/api/library/watched/603' }),
    ]);
    for (const res of responses) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized' });
    }
  });
});

// --- S8: "look for a better version" through the API -----------------------

/** A playable 720p item the upgrade search can beat. */
function readyItem720() {
  const dir = path.join(libraryDir, 'media', 'movies', 'The Matrix (1999)');
  fs.mkdirSync(dir, { recursive: true });
  const video = path.join(dir, 'The Matrix (1999).mkv');
  fs.writeFileSync(video, 'video-bytes');
  const created = library.create({
    tmdbId: 603,
    imdbId: 'tt0133093',
    title: 'The Matrix',
    year: 1999,
    qualityProfile: 'auto',
  });
  library.update(created.id, {
    mediaState: 'ready',
    subtitleState: 'ready',
    filePath: video,
    selectedInfoHash: 'bbb222',
    selectedTitle: WEB_DL_720.title,
    selectedQuality: '720p WEB-DL H.264',
  });
  return { item: library.get(created.id)!, dir, video };
}

describe('POST /api/library/:itemId/upgrade (S8)', () => {
  it('starts the download of the strictly better release', async () => {
    const { item, video } = readyItem720();

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {});

    expect(res.statusCode).toBe(200);
    expect(res.json().upgraded).toBe(true);
    expect(res.json().selected).toMatchObject({
      title: WEB_DL_1080.title,
      resolution: '1080p',
      infoHash: 'aaa111',
    });
    expect(upgradesStarted).toEqual([item.id]);

    const stored = library.get(item.id)!;
    // The old version stays the playable one until the swap (S8).
    expect(stored).toMatchObject({
      mediaState: 'ready',
      filePath: video,
      selectedInfoHash: 'bbb222',
      upgradeState: 'searching',
      upgradeInfoHash: 'aaa111',
      upgradeQuality: '1080p WEB-DL H.264',
    });
    expect(res.json().item.upgrade).toEqual({
      state: 'searching',
      quality: '1080p WEB-DL H.264',
      progress: null,
    });
    // Nothing restarted the media download of this item.
    expect(downloadsStarted).toEqual([]);
  });

  it('answers no_better_release and changes nothing', async () => {
    const { item, video } = readyItemWithTracks();

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {});

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      upgraded: false,
      reason: 'no_better_release',
    });
    expect(upgradesStarted).toEqual([]);
    const stored = library.get(item.id)!;
    expect(stored).toMatchObject({
      mediaState: 'ready',
      filePath: video,
      selectedInfoHash: 'aaa111',
      upgradeState: null,
      upgradeInfoHash: null,
    });
  });

  it('refuses an archived item: nothing would ever poll its upgrade', async () => {
    const { item } = readyItem720();
    library.update(item.id, { archivedAt: Date.now() });

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {});

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
    expect(upgradesStarted).toEqual([]);
    expect(searchCalls()).toEqual([]);
    expect(library.get(item.id)?.upgradeState).toBeNull();
  });

  it('refuses an item that is not playable yet', async () => {
    const { item } = readyItem720();
    library.update(item.id, { mediaState: 'downloading', filePath: null });

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {});

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'not_ready' });
    expect(upgradesStarted).toEqual([]);
    expect(searchCalls()).toEqual([]);
  });

  it('does not start a second upgrade while one is running', async () => {
    const { item } = readyItem720();
    library.update(item.id, {
      upgradeState: 'downloading',
      upgradeInfoHash: 'aaa111',
      upgradeQuality: '1080p WEB-DL H.264',
    });

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {});

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      upgraded: false,
      reason: 'upgrade_in_progress',
    });
    expect(upgradesStarted).toEqual([]);
  });

  it('claims the run before searching and always releases it', async () => {
    const { item, video } = readyItem720();
    let release!: () => void;
    searchHold = new Promise<void>((done) => (release = done));
    const url = `/api/library/${item.id}/upgrade`;
    const tick = () => new Promise((next) => setTimeout(next, 2));

    const first = authedPost(url, {});
    while (searchCalls().length === 0) await tick();
    const second = authedPost(url, {});
    // A claimed run never searches a second time: give it the chance to.
    for (let n = 0; n < 50 && searchCalls().length < 2; n += 1) await tick();
    release();
    const answers = (await Promise.all([first, second])).map((r) => r.json());

    // The second request neither searches nor starts a competing upgrade.
    expect(answers.map((b) => b.upgraded)).toEqual([true, false]);
    expect(answers[1].reason).toBe('upgrade_in_progress');
    expect(upgradesStarted).toEqual([item.id]);

    const clear = () =>
      library.update(item.id, { upgradeState: null, upgradeInfoHash: null });
    // A run that ended releases the claim: a retry is not blocked.
    clear();
    expect((await authedPost(url, {})).json().upgraded).toBe(true);
    // And so does a failure thrown under it (TMDB knows no movie 999).
    const ghost = library.create({ tmdbId: 999, title: 'Ghost', year: 2000 });
    library.update(ghost.id, { mediaState: 'ready', filePath: video });
    const failed = await authedPost(`/api/library/${ghost.id}/upgrade`, {});
    expect(failed.statusCode).toBe(502);
    respond = (target) =>
      target.pathname === '/3/movie/999'
        ? { body: { ...MATRIX_RAW, id: 999 } }
        : defaultResponder(target);
    const retried = await authedPost(`/api/library/${ghost.id}/upgrade`, {});
    expect(retried.json().upgraded).toBe(true);
  });

  it('exposes the upgrade state and its progress on the item', async () => {
    const { item } = readyItem720();
    library.update(item.id, {
      upgradeState: 'downloading',
      upgradeInfoHash: 'aaa111',
      upgradeQuality: '1080p WEB-DL H.264',
    });
    upgradeProgress.set(item.id, {
      fraction: 0.5,
      downloadedBytes: 10,
      totalBytes: 20,
      etaSeconds: 60,
    });

    const listed = await authedGet('/api/library/items');

    expect(items(listed)[0].upgrade).toEqual({
      state: 'downloading',
      quality: '1080p WEB-DL H.264',
      progress: {
        fraction: 0.5,
        downloadedBytes: 10,
        totalBytes: 20,
        etaSeconds: 60,
      },
    });
    // The media progress belongs to the media download only (S2).
    expect(items(listed)[0].progress).toBeNull();
  });

  it('keeps the saved progress in every unfinished state, never once ready', async () => {
    const { item } = readyItem720();
    library.update(item.id, {
      selectedInfoHash: 'AAA111',
      partialInfoHash: 'aaa111',
      partialTitle: 'Release A',
      partialFraction: 0.99,
      partialDownloadedBytes: 99,
      partialTotalBytes: 100,
    });
    for (const mediaState of [
      'searching',
      'downloading',
      'stalled',
      'failed',
      'rejected',
      'no-torrent-found',
    ] as const) {
      library.update(item.id, { mediaState });
      const listed = await authedGet('/api/library/items');
      expect(items(listed)[0].progress, mediaState).toEqual({
        fraction: 0.99,
        downloadedBytes: 99,
        totalBytes: 100,
        etaSeconds: null,
        savedFrom: 'Release A',
      });
    }
    for (const mediaState of ['importing', 'ready'] as const) {
      library.update(item.id, { mediaState });
      const listed = await authedGet('/api/library/items');
      expect(items(listed)[0].progress, mediaState).toBeNull();
    }
  });

  it('hides the saved progress while another release is being fetched', async () => {
    const { item } = readyItem720();
    library.update(item.id, {
      selectedInfoHash: 'bbb222',
      partialInfoHash: 'aaa111',
      partialTitle: 'Release A',
      partialFraction: 0.99,
      partialDownloadedBytes: 99,
      partialTotalBytes: 100,
    });
    for (const mediaState of ['searching', 'downloading'] as const) {
      library.update(item.id, { mediaState });
      const listed = await authedGet('/api/library/items');
      expect(items(listed)[0].progress, mediaState).toBeNull();
    }
    // Once it gave up, what is on disk is worth showing again.
    library.update(item.id, { mediaState: 'stalled' });
    const listed = await authedGet('/api/library/items');
    expect(items(listed)[0].progress).toMatchObject({
      fraction: 0.99,
      savedFrom: 'Release A',
    });
  });

  it('sends upgrade: null for an item that is not upgrading', async () => {
    readyItemWithTracks();

    const listed = await authedGet('/api/library/items');

    expect(items(listed)[0].upgrade).toBeNull();
  });

  it('answers 404 for an unknown item and 400 for a bad id', async () => {
    const missing = await authedPost('/api/library/999/upgrade', {});
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'not_found' });

    const bad = await authedPost('/api/library/abc/upgrade', {});
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'invalid_request' });
  });

  it('never sends the stored magnet url with the upgrade payload', async () => {
    const { item } = readyItem720();

    const started = await authedPost(`/api/library/${item.id}/upgrade`, {});
    const listed = await authedGet('/api/library/items');

    // The Prowlarr proxy url carries the api key in its query string.
    for (const body of [started.json(), listed.json()]) {
      expect(JSON.stringify(body)).not.toContain('apikey');
      expect(JSON.stringify(body)).not.toContain('magnet');
    }
    expect(listed.json().items[0].selectedMagnetUrl).toBeUndefined();
    expect(listed.json().items[0].upgradeMagnetUrl).toBeUndefined();
  });

  it('never sends the absolute upgrade download path with the item', async () => {
    const { item } = readyItem720();
    library.update(item.id, {
      upgradeState: 'downloading',
      upgradeInfoHash: 'aaa111',
      upgradeQuality: '1080p WEB-DL H.264',
      upgradeDownloadPath: path.join(
        libraryDir,
        'torrents',
        'The.Matrix.1999.1080p',
      ),
    });

    const listed = await authedGet('/api/library/items');

    // A backend path (the torrent tree) is no business of the browser.
    expect(items(listed)[0]).not.toHaveProperty('upgradeDownloadPath');
    expect(JSON.stringify(listed.json())).not.toContain('torrents');
  });

  it('rejects an upgrade request without a session cookie', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/library/7/upgrade',
    });
    expect(res.statusCode).toBe(401);
  });
});

// --- S1: advanced download ------------------------------------------------

/**
 * The case from the request: the 720p release carries the original audio and
 * the automatic 1080p pick does not. The user chooses it by hand.
 */
const KOREAN_720 = {
  title: 'The.Matrix.1999.720p.WEB-DL.KOREAN.x264.AAC-NTb',
  size: 2 * GB,
  seeders: 40,
  leechers: 4,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/10',
  magnetUrl: 'https://prowlarr.test/1/download?apikey=key&link=korean',
  infoHash: 'fff666',
  indexer: 'TestIndexer',
};

/** Every fixture of this block, so the listing can be checked as a whole. */
function withKorean(): void {
  respond = (url) =>
    url.pathname === '/api/v1/search'
      ? { body: [WEB_DL_720, KOREAN_720, CAM, WEB_DL_1080] }
      : defaultResponder(url);
}

describe('GET /api/library/releases (S1)', () => {
  it('lists every candidate best first and flags the automatic pick', async () => {
    withKorean();

    const res = await authedGet('/api/library/releases?tmdbId=603');
    expect(res.statusCode).toBe(200);

    const releases = res.json().releases as Record<string, unknown>[];
    expect(releases.map((r) => r.id)).toEqual([
      'aaa111',
      'fff666',
      'bbb222',
      'ccc333',
    ]);
    expect(releases[0]).toMatchObject({
      id: 'aaa111',
      name: WEB_DL_1080.title,
      resolution: '1080p',
      source: 'WEB-DL',
      codec: 'H.264',
      bitDepth: null,
      audio: 'E-AC3',
      sizeBytes: 4 * GB,
      seeders: 30,
      leechers: 2,
      languages: [],
      recommended: true,
      eligible: true,
      rejectedReason: null,
    });
    expect(releases.filter((r) => r.recommended)).toHaveLength(1);
  });

  it('labels each release with the indexer that found it (T1)', async () => {
    respond = (url) =>
      url.pathname === '/api/v1/search'
        ? {
            body: [
              { ...WEB_DL_1080, indexer: 'YTS' },
              { ...WEB_DL_720, indexer: 'The Pirate Bay' },
            ],
          }
        : defaultResponder(url);

    const res = await authedGet('/api/library/releases?tmdbId=603');
    const releases = res.json().releases as { name: string; indexer: string }[];

    expect(
      Object.fromEntries(releases.map((r) => [r.name, r.indexer])),
    ).toEqual({
      [WEB_DL_1080.title]: 'YTS',
      [WEB_DL_720.title]: 'The Pirate Bay',
    });
  });

  it('keeps the releases the profile rejects and says why', async () => {
    withKorean();

    const res = await authedGet('/api/library/releases?tmdbId=603');
    const cam = (res.json().releases as Record<string, unknown>[]).find(
      (release) => release.id === 'ccc333',
    );

    expect(cam).toMatchObject({
      name: CAM.title,
      recommended: false,
      eligible: false,
      rejectedReason: 'CAM release',
    });
  });

  it('reads the language tags of the name', async () => {
    withKorean();

    const res = await authedGet('/api/library/releases?tmdbId=603');
    const korean = (res.json().releases as Record<string, unknown>[]).find(
      (release) => release.id === 'fff666',
    );

    expect(korean?.languages).toEqual(['Korean']);
  });

  it('never sends a magnet, a proxy url or an api key', async () => {
    withKorean();

    const res = await authedGet('/api/library/releases?tmdbId=603');
    const text = res.body;
    for (const secret of [
      'apikey',
      'magnet',
      'prowlarr.test',
      'downloadUrl',
      'selectedMagnetUrl',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(res.json().releases[0]).not.toHaveProperty('magnetUrl');
  });

  it('never echoes the indexer download url when a release is chosen', async () => {
    withKorean();

    const res = await authedPost('/api/library/request', { tmdbId: 603 });

    expect(res.statusCode).toBe(200);
    for (const secret of ['downloadUrl', 'prowlarr.test', 'apikey', 'magnet']) {
      expect(res.body, secret).not.toContain(secret);
    }
    expect(res.json().selected).not.toHaveProperty('downloadUrl');
  });

  it('recommends what the item quality profile would pick', async () => {
    withKorean();
    // The profile is stored on the item by its own request.
    await authedPost('/api/library/request', {
      tmdbId: 603,
      qualityProfile: 'minimal',
    });

    const res = await authedGet('/api/library/releases?tmdbId=603');
    const recommended = (
      res.json().releases as Record<string, unknown>[]
    ).filter((release) => release.recommended);

    expect(recommended).toHaveLength(1);
    // Minimal is a size policy: both 720p files are 2 GB, the healthier swarm
    // decides.
    expect(recommended[0].id).toBe('fff666');
  });

  it('answers an empty list when the indexer knows nothing', async () => {
    respond = (url) =>
      url.pathname === '/api/v1/search' ? { body: [] } : defaultResponder(url);

    const res = await authedGet('/api/library/releases?tmdbId=603');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ releases: [] });
  });

  it('rejects a missing or invalid tmdbId', async () => {
    for (const url of [
      '/api/library/releases',
      '/api/library/releases?tmdbId=abc',
      '/api/library/releases?tmdbId=0',
    ]) {
      const res = await authedGet(url);
      expect(res.statusCode, url).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_request' });
    }
    expect(calls).toHaveLength(0);
  });
});

describe('POST /api/library/request with a chosen release (S1)', () => {
  it('stores and downloads the chosen release, not the automatic pick', async () => {
    withKorean();

    const res = await authedPost('/api/library/request', {
      tmdbId: 603,
      releaseId: 'fff666',
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.item).toMatchObject({
      mediaState: 'searching',
      selectedTitle: KOREAN_720.title,
      selectedInfoHash: 'fff666',
      selectedQuality: '720p WEB-DL H.264',
    });
    expect(body.selected).toMatchObject({
      infoHash: 'fff666',
      resolution: '720p',
    });

    const stored = library.get(body.item.id);
    expect(stored?.selectedMagnetUrl).toBe(KOREAN_720.magnetUrl);
    // The download run must not swap it for another release.
    expect(stored?.selectedManual).toBe(true);
    expect(downloadsStarted).toEqual([body.item.id]);

    // A plain Download afterwards is an automatic pick again.
    await authedPost('/api/library/request', { tmdbId: 603 });
    expect(library.get(body.item.id)?.selectedManual).toBe(false);
  });

  it('resolves the magnet itself and ignores one sent by the client', async () => {
    withKorean();

    const res = await authedPost('/api/library/request', {
      tmdbId: 603,
      releaseId: 'fff666',
      magnetUrl: 'magnet:?xt=urn:btih:EVIL',
      selectedMagnetUrl: 'magnet:?xt=urn:btih:EVIL',
    });
    expect(res.statusCode).toBe(200);

    const stored = library.get(res.json().item.id);
    expect(stored?.selectedMagnetUrl).toBe(KOREAN_720.magnetUrl);
  });

  it('lets the user choose a release the profile would reject', async () => {
    withKorean();

    const res = await authedPost('/api/library/request', {
      tmdbId: 603,
      releaseId: 'ccc333',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().item).toMatchObject({
      selectedTitle: CAM.title,
      selectedInfoHash: 'ccc333',
      selectedQuality: 'CAM H.264',
    });
    expect(downloadsStarted).toEqual([res.json().item.id]);
  });

  it('answers 404 release_not_found and stores nothing for an unknown id', async () => {
    withKorean();

    const res = await authedPost('/api/library/request', {
      tmdbId: 603,
      releaseId: 'deadbeef',
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'release_not_found' });
    expect(library.list()).toEqual([]);
    expect(downloadsStarted).toEqual([]);
  });

  it('keeps the ready no-op when a release is sent (replacing is T2)', async () => {
    withKorean();
    const first = await authedPost('/api/library/request', { tmdbId: 603 });
    const id = first.json().item.id;
    library.update(id, {
      mediaState: 'ready',
      filePath: '/library/media/movies/x/x.mp4',
    });
    const searchesBefore = searchCalls().length;
    downloadsStarted.length = 0;

    const res = await authedPost('/api/library/request', {
      tmdbId: 603,
      releaseId: 'fff666',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().item.mediaState).toBe('ready');
    expect(library.get(id)?.selectedInfoHash).toBe('aaa111');
    expect(searchCalls().length).toBe(searchesBefore);
    expect(downloadsStarted).toEqual([]);
  });

  it('refuses below the free-space guard before searching or storing', async () => {
    withKorean();
    hasSpace = false;

    const res = await authedPost('/api/library/request', {
      tmdbId: 603,
      releaseId: 'fff666',
    });

    expect(res.statusCode).toBe(507);
    expect(res.json()).toEqual({ error: 'insufficient_storage' });
    expect(library.list()).toEqual([]);
    expect(searchCalls()).toEqual([]);
    expect(downloadsStarted).toEqual([]);
  });

  it('rejects a releaseId that is not a string', async () => {
    const res = await authedPost('/api/library/request', {
      tmdbId: 603,
      releaseId: 42,
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
    expect(library.list()).toEqual([]);
  });
});

// --- T2: replacing the file of a playable movie (S1) ----------------------

/** A playable movie whose file is the 1080p release the normal Download takes. */
function readyItem1080() {
  const dir = path.join(libraryDir, 'media', 'movies', 'The Matrix (1999)');
  fs.mkdirSync(dir, { recursive: true });
  const video = path.join(dir, 'The Matrix (1999).mkv');
  fs.writeFileSync(video, 'video-bytes');
  const created = library.create({
    tmdbId: 603,
    imdbId: 'tt0133093',
    title: 'The Matrix',
    year: 1999,
    qualityProfile: 'auto',
  });
  library.update(created.id, {
    mediaState: 'ready',
    subtitleState: 'ready',
    filePath: video,
    selectedInfoHash: 'aaa111',
    selectedTitle: WEB_DL_1080.title,
    selectedQuality: '1080p WEB-DL H.264',
  });
  return { item: library.get(created.id)!, dir, video };
}

describe('GET /api/library/releases current release (S1, T2)', () => {
  it('flags the release the file on disk came from and nothing else', async () => {
    withKorean();
    readyItem1080();

    const res = await authedGet('/api/library/releases?tmdbId=603');

    expect(res.statusCode).toBe(200);
    expect(
      (res.json().releases as { id: string; current: boolean }[]).map(
        (release) => [release.id, release.current],
      ),
    ).toEqual([
      ['aaa111', true],
      ['fff666', false],
      ['bbb222', false],
      ['ccc333', false],
    ]);
  });

  it('compares the stored info hash whatever its case', async () => {
    withKorean();
    const { item } = readyItem1080();
    library.update(item.id, { selectedInfoHash: 'FFF666' });

    const res = await authedGet('/api/library/releases?tmdbId=603');
    const current = (
      res.json().releases as { id: string; current: boolean }[]
    ).filter((release) => release.current);

    expect(current.map((release) => release.id)).toEqual(['fff666']);
  });

  it('flags nothing when the movie has no library item', async () => {
    withKorean();

    const res = await authedGet('/api/library/releases?tmdbId=603');

    expect(
      (res.json().releases as { current: boolean }[]).every(
        (release) => !release.current,
      ),
    ).toBe(true);
  });

  it('flags nothing for an item without a file on disk', async () => {
    withKorean();
    // A failed attempt stored its release, but there is no current file: the
    // same release must stay chooseable for the retry.
    const created = library.create({ tmdbId: 603, title: 'The Matrix' });
    library.update(created.id, {
      mediaState: 'failed',
      selectedInfoHash: 'fff666',
      selectedTitle: KOREAN_720.title,
    });

    const res = await authedGet('/api/library/releases?tmdbId=603');

    expect(
      (res.json().releases as { current: boolean }[]).every(
        (release) => !release.current,
      ),
    ).toBe(true);
  });
});

describe('POST /api/library/:itemId/upgrade with a chosen release (S1, T2)', () => {
  it('starts the run of the chosen release even at a lower resolution', async () => {
    withKorean();
    const { item, video } = readyItem1080();

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {
      releaseId: 'fff666',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().upgraded).toBe(true);
    expect(res.json().selected).toMatchObject({
      infoHash: 'fff666',
      resolution: '720p',
    });
    expect(upgradesStarted).toEqual([item.id]);

    const stored = library.get(item.id)!;
    // The old file stays the playable one until the swap.
    expect(stored).toMatchObject({
      mediaState: 'ready',
      filePath: video,
      selectedInfoHash: 'aaa111',
      upgradeState: 'searching',
      upgradeTitle: KOREAN_720.title,
      upgradeInfoHash: 'fff666',
      upgradeQuality: '720p WEB-DL H.264',
      upgradeManual: true,
    });
    // The magnet was resolved server-side from the id the client sent.
    expect(stored.upgradeMagnetUrl).toBe(KOREAN_720.magnetUrl);
    expect(res.json().item.upgrade).toEqual({
      state: 'searching',
      quality: '720p WEB-DL H.264',
      progress: null,
    });
    expect(downloadsStarted).toEqual([]);
    expect(itemEvents.list(item.id).map((event) => event.message)).toContain(
      `Chosen version: ${KOREAN_720.title} (720p WEB-DL H.264)`,
    );
  });

  it('lets the user choose a release the profile rejects', async () => {
    withKorean();
    const { item } = readyItem1080();

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {
      releaseId: 'ccc333',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().upgraded).toBe(true);
    expect(library.get(item.id)).toMatchObject({
      upgradeInfoHash: 'ccc333',
      upgradeTitle: CAM.title,
      upgradeQuality: 'CAM H.264',
    });
    expect(upgradesStarted).toEqual([item.id]);
  });

  it('answers 404 release_not_found for an unknown id and changes nothing', async () => {
    withKorean();
    const { item, video } = readyItem1080();

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {
      releaseId: 'deadbeef',
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'release_not_found' });
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'ready',
      filePath: video,
      selectedInfoHash: 'aaa111',
      upgradeState: null,
      upgradeInfoHash: null,
      upgradeTitle: null,
      upgradeQuality: null,
    });
    expect(upgradesStarted).toEqual([]);
  });

  it('answers 409 already_current for the release on disk, whatever its case', async () => {
    withKorean();
    const { item, video } = readyItem1080();

    for (const releaseId of ['aaa111', 'AAA111']) {
      const res = await authedPost(`/api/library/${item.id}/upgrade`, {
        releaseId,
      });

      expect(res.statusCode, releaseId).toBe(409);
      expect(res.json()).toEqual({ error: 'already_current' });
    }

    expect(library.get(item.id)).toMatchObject({
      filePath: video,
      selectedInfoHash: 'aaa111',
      upgradeState: null,
      upgradeInfoHash: null,
    });
    expect(upgradesStarted).toEqual([]);
  });

  it('refuses a chosen release for an item that is not playable yet', async () => {
    withKorean();
    const { item } = readyItem720();
    library.update(item.id, { mediaState: 'downloading', filePath: null });

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {
      releaseId: 'fff666',
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'not_ready' });
    expect(upgradesStarted).toEqual([]);
    expect(searchCalls()).toEqual([]);
    expect(library.get(item.id)?.upgradeState).toBeNull();
  });

  it('refuses a chosen release for an archived item', async () => {
    withKorean();
    const { item } = readyItem1080();
    library.update(item.id, { archivedAt: Date.now() });

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {
      releaseId: 'fff666',
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
    expect(upgradesStarted).toEqual([]);
    expect(searchCalls()).toEqual([]);
    expect(library.get(item.id)?.upgradeState).toBeNull();
  });

  it('refuses a chosen release below the free-space guard before searching', async () => {
    withKorean();
    const { item } = readyItem1080();
    hasSpace = false;

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {
      releaseId: 'fff666',
    });

    expect(res.statusCode).toBe(507);
    expect(res.json()).toEqual({ error: 'insufficient_storage' });
    expect(searchCalls()).toEqual([]);
    expect(upgradesStarted).toEqual([]);
    expect(library.get(item.id)?.upgradeState).toBeNull();
  });

  it('starts a single run when the same chosen release is posted twice', async () => {
    withKorean();
    const { item } = readyItem1080();
    let release!: () => void;
    searchHold = new Promise<void>((done) => (release = done));
    const url = `/api/library/${item.id}/upgrade`;
    const tick = () => new Promise((next) => setTimeout(next, 2));

    const first = authedPost(url, { releaseId: 'fff666' });
    while (searchCalls().length === 0) await tick();
    const second = authedPost(url, { releaseId: 'bbb222' });
    for (let n = 0; n < 50 && searchCalls().length < 2; n += 1) await tick();
    release();
    const answers = (await Promise.all([first, second])).map((r) => r.json());

    expect(answers.map((body) => body.upgraded)).toEqual([true, false]);
    expect(answers[1].reason).toBe('upgrade_in_progress');
    expect(upgradesStarted).toEqual([item.id]);
    expect(library.get(item.id)?.upgradeInfoHash).toBe('fff666');
  });

  it('never sends a magnet or the api key with a chosen upgrade', async () => {
    withKorean();
    const { item } = readyItem1080();

    const started = await authedPost(`/api/library/${item.id}/upgrade`, {
      releaseId: 'fff666',
    });
    const listed = await authedGet('/api/library/items');

    for (const body of [started.json(), listed.json()]) {
      const text = JSON.stringify(body);
      expect(text).not.toContain('apikey');
      expect(text).not.toContain('magnet');
    }
  });

  it('keeps the strictly-better search when no release is sent', async () => {
    withKorean();
    const { item } = readyItem720();

    // An empty id means "let the backend pick", exactly like omitting it.
    const res = await authedPost(`/api/library/${item.id}/upgrade`, {
      releaseId: '',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().upgraded).toBe(true);
    expect(res.json().selected.infoHash).toBe('aaa111');
    expect(itemEvents.list(item.id).map((event) => event.message)).toContain(
      `Better version found: ${WEB_DL_1080.title} (1080p WEB-DL H.264)`,
    );
  });

  it('rejects a releaseId that is not a string', async () => {
    withKorean();
    const { item } = readyItem1080();

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {
      releaseId: 42,
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
    expect(library.get(item.id)?.upgradeState).toBeNull();
    expect(upgradesStarted).toEqual([]);
  });
});

// --- L6: the automatic pick prefers what the id indexers know ---------------

/** The YTS release of The Matrix: an id term finds it, and it scores lower. */
const L6_YTS_BDRIP = {
  title: 'The.Matrix.1999.1080p.BluRay.x264-AMIABLE',
  size: 2 * GB,
  seeders: 8,
  leechers: 1,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/l6-yts',
  magnetUrl: 'https://prowlarr.test/1/download?apikey=key&link=l6-yts',
  infoHash: 'a0000011',
  indexer: 'YTS',
  imdbId: 'tt0133093',
  tmdbId: 603,
};

/** The text-only release of the same movie: no ids, a nicer-looking name. */
const L6_TPB_WEB_DL = {
  title: 'The Matrix 1999 1080p WEB-DL H.264 PiRaTeS',
  size: 7.6 * GB,
  seeders: 40,
  leechers: 3,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/l6-tpb',
  magnetUrl: null,
  infoHash: 'a0000012',
  indexer: 'The Pirate Bay',
};

function isIdTerm(url: URL): boolean {
  const query = url.searchParams.get('query') ?? '';
  return query.startsWith('imdbid:') || query.startsWith('tmdbid:');
}

/** Only the id-capable indexer answers the id terms, only TPB the titles. */
function mixedResponder(url: URL): FakeResponse {
  if (url.pathname === '/3/movie/603') return { body: MATRIX_RAW };
  if (url.pathname === '/api/v1/search') {
    return { body: isIdTerm(url) ? [L6_YTS_BDRIP] : [L6_TPB_WEB_DL] };
  }
  return { status: 404, body: { status_message: 'not found' } };
}

describe('automatic pick: the id indexers win (L6)', () => {
  it('downloads the id-found release although the text hit scores better', async () => {
    respond = mixedResponder;

    const res = await authedPost('/api/library/request', { tmdbId: 603 });

    expect(res.statusCode).toBe(200);
    // Live regression L6: adding a text indexer moved The Matrix from its YTS
    // BRRip to a 7.6 GB text-only WEB-DL. A normal Download must keep taking
    // what the id indexers offer.
    expect(res.json().selected).toMatchObject({
      infoHash: L6_YTS_BDRIP.infoHash,
      indexer: 'YTS',
    });
    expect(res.json().item.selectedInfoHash).toBe(L6_YTS_BDRIP.infoHash);
    expect(downloadsStarted).toHaveLength(1);
  });

  it('lists every release and marks that same one recommended', async () => {
    respond = mixedResponder;

    const res = await authedGet('/api/library/releases?tmdbId=603');

    const { releases } = res.json();
    expect(releases.map((r: { id: string }) => r.id).sort()).toEqual([
      L6_YTS_BDRIP.infoHash,
      L6_TPB_WEB_DL.infoHash,
    ]);
    // "Recommended" in the picker is exactly what Download would fetch.
    expect(
      releases
        .filter((r: { recommended: boolean }) => r.recommended)
        .map((r: { id: string }) => r.id),
    ).toEqual([L6_YTS_BDRIP.infoHash]);
    // Which kind of term found a release stays internal: the payload keeps
    // exactly the fields the picker already had.
    expect(Object.keys(releases[0]).sort()).toEqual(
      [
        'id',
        'name',
        'indexer',
        'resolution',
        'source',
        'codec',
        'bitDepth',
        'audio',
        'sizeBytes',
        'seeders',
        'leechers',
        'languages',
        'recommended',
        'current',
        'eligible',
        'rejectedReason',
      ].sort(),
    );
  });

  it('counts only what a Download could fetch in the availability hint', async () => {
    respond = mixedResponder;

    const res = await authedGet('/api/library/availability?tmdbId=603');

    const body = res.json();
    expect(body.available).toBe(true);
    expect(body.candidates.map((c: { infoHash: string }) => c.infoHash)).toEqual(
      [L6_YTS_BDRIP.infoHash],
    );
    expect(body.candidates[0]).not.toHaveProperty('found');
  });

  it('falls back to a text-only release when the id indexers know nothing', async () => {
    respond = (url) => {
      if (url.pathname === '/3/movie/603') return { body: MATRIX_RAW };
      if (url.pathname === '/api/v1/search') return { body: [L6_TPB_WEB_DL] };
      return { status: 404, body: { status_message: 'not found' } };
    };

    const request = await authedPost('/api/library/request', { tmdbId: 603 });

    // A movie only the text-only indexers have still downloads.
    expect(request.json().selected.infoHash).toBe(L6_TPB_WEB_DL.infoHash);
    const availability = await authedGet(
      '/api/library/availability?tmdbId=603',
    );
    expect(
      availability
        .json()
        .candidates.map((c: { infoHash: string }) => c.infoHash),
    ).toEqual([L6_TPB_WEB_DL.infoHash]);
  });

  it('the better-version search prefers the id-found release too', async () => {
    const { item } = readyItem720();
    respond = mixedResponder;

    const res = await authedPost(`/api/library/${item.id}/upgrade`, {});

    expect(res.json().upgraded).toBe(true);
    expect(res.json().selected.infoHash).toBe(L6_YTS_BDRIP.infoHash);
    expect(library.get(item.id)?.upgradeInfoHash).toBe(L6_YTS_BDRIP.infoHash);
  });
});
