import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createLibrary } from '../src/library.js';
import { createSettings } from '../src/settings.js';
import { createStorage } from '../src/storage.js';
import { createCapabilities } from '../src/capabilities.js';
import { createTmdb, type FetchLike } from '../src/tmdb.js';
import { createIndexer, type IndexerFetch } from '../src/indexer.js';
import type { Downloads } from '../src/downloads.js';

const MOVIE = {
  id: 603,
  title: 'The Matrix',
  imdb_id: 'tt0133093',
  release_date: '1999-03-31',
  original_language: 'ko',
};
const CANDIDATE = {
  title: 'The.Matrix.1999.1080p.WEB-DL.H.264-GROUP',
  size: 4 * 1024 ** 3,
  seeders: 30,
  leechers: 2,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/1',
  magnetUrl: 'magnet:?xt=urn:btih:aaa111',
  infoHash: 'aaa111',
  indexer: 'TestIndexer',
};

const TOKEN = 'worker-token';
let tmp: string;
let db: Database.Database;
let app: ReturnType<typeof buildApp>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-settings-request-'));
  db = new Database(':memory:');
  migrate(db);
  const settings = createSettings(db);
  const capabilities = createCapabilities({ settings, hardwareTranscode: false });
  const storage = createStorage({
    libraryDir: tmp,
    settings,
    minFreeGbDefault: 20,
    statfs: () => ({ bsize: 1024, blocks: 1_000_000_000, bfree: 999_999_000 }),
  });
  const fetchImpl: FetchLike & IndexerFetch = async (input) => {
    const url = new URL(input);
    const movie = url.pathname === '/3/movie/603';
    const search = url.pathname === '/api/v1/search';
    return new Response(JSON.stringify(movie ? MOVIE : search ? [CANDIDATE] : {}), {
      status: movie || search ? 200 : 404,
      headers: { 'content-type': 'application/json' },
    });
  };
  app = buildApp({
    auth: createAuth(db, 'secret123'),
    db,
    settings,
    storage,
    capabilities,
    workerToken: TOKEN,
    tmdb: createTmdb({ baseUrl: 'https://tmdb.test/3', apiKey: 'k', fetch: fetchImpl }),
    indexer: createIndexer({ baseUrl: 'https://prowlarr.test', apiKey: 'k', fetch: fetchImpl, preferH264: true }),
    defaultProfile: 'auto',
    subtitleLanguages: ['es'],
    downloads: { startDownload: async () => {}, pollDownloads: async () => {} } satisfies Partial<Downloads> as unknown as Downloads,
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function authed(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: 'secret123' },
  });
  const raw = res.headers['set-cookie'];
  const cookie = Array.isArray(raw) ? raw.join('; ') : String(raw ?? '');
  const token = parseCookies(cookie).cinema_session;
  return app.inject({
    method,
    url,
    payload: payload as Record<string, unknown>,
    headers: { cookie: `cinema_session=${token}` },
  });
}

describe('stored settings drive library behaviour', () => {
  it('uses the saved quality profile for a request that omits one', async () => {
    await authed('PUT', '/api/settings', { qualityProfile: 'max' });
    await authed('POST', '/api/library/request', { tmdbId: 603 });

    const items = await authed('GET', '/api/library/items');
    expect(items.json().items[0].qualityProfile).toBe('max');
  });

  it('uses the saved subtitle languages for a claimed job', async () => {
    await authed('PUT', '/api/settings', { subtitleLanguages: ['ko', 'en'] });

    const library = createLibrary(db);
    const created = library.create({ tmdbId: 603, title: 'The Matrix', year: 1999 });
    library.update(created.id, {
      mediaState: 'ready',
      subtitleState: 'pending',
      filePath: path.join(tmp, 'media', 'movies', 'm', 'm.mp4'),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/internal/subtitle-jobs/claim',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.json().job.languages).toEqual(['ko', 'en']);
  });

  it('stores the TMDB original language and hands it to the worker (T19)', async () => {
    await authed('POST', '/api/library/request', { tmdbId: 603 });
    const library = createLibrary(db);
    const item = library.list()[0];
    expect(item.originalLanguage).toBe('ko');

    library.update(item.id, {
      mediaState: 'ready',
      subtitleState: 'pending',
      filePath: path.join(tmp, 'media', 'movies', 'm', 'm.mp4'),
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/internal/subtitle-jobs/claim',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.json().job.originalLanguage).toBe('ko');
  });
});
