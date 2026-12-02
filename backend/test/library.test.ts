import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createLibrary } from '../src/library.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createTmdb, type FetchLike } from '../src/tmdb.js';
import { createIndexer, type IndexerFetch } from '../src/indexer.js';
import type { Downloads, ItemProgress } from '../src/downloads.js';
import { createEvents, type Events } from '../src/events.js';
import type { Storage } from '../src/storage.js';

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
let itemProgress: Map<number, ItemProgress>;
let itemEvents: Events;
let hasSpace: boolean;
let app: ReturnType<typeof buildApp>;

async function buildTestApp(): Promise<void> {
  db = new Database(':memory:');
  migrate(db);
  calls = [];
  headers = [];
  respond = defaultResponder;
  downloadsStarted = [];
  itemProgress = new Map();
  hasSpace = true;

  const fetchImpl: FetchLike & IndexerFetch = async (input, init) => {
    const url = new URL(input);
    calls.push(url);
    headers.push({ ...(init?.headers ?? {}) });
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
      pollDownloads: async () => {},
      progressFor: (itemId: number) => itemProgress.get(itemId) ?? null,
    } satisfies Downloads,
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

function searchCalls(): URL[] {
  return calls.filter((u) => u.pathname === '/api/v1/search');
}

beforeEach(async () => {
  await buildTestApp();
});

afterEach(async () => {
  await app.close();
  db.close();
});

// --- tests ---------------------------------------------------------------

describe('items migration', () => {
  it('adds the items table with its defaults and is idempotent', () => {
    const fresh = new Database(':memory:');
    migrate(fresh);
    migrate(fresh);

    const versions = fresh
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all() as { version: number }[];
    expect(versions.map((row) => row.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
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
        url: '/api/library/request',
        payload: { tmdbId: 603 },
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
