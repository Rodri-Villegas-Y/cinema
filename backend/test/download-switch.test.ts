/**
 * Download visibility and switching release (odd/tasks/download-switch.md),
 * through the HTTP API with the real download, import and cleanup services and
 * a fake qBittorrent that writes and deletes files in a temp directory.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import { createLibrary, type LibraryStore } from '../src/library.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createTmdb } from '../src/tmdb.js';
import { createDownloads, type Downloads } from '../src/downloads.js';
import { createImports, type Imports } from '../src/imports.js';
import { createRemoval } from '../src/removal.js';
import {
  createTorrentCleanup,
  type TorrentCleanup,
} from '../src/torrent-cleanup.js';
import type { IndexerCandidate } from '../src/indexer.js';
import { parseRelease } from '../src/release.js';
import { score } from '../src/quality.js';
import type { Storage } from '../src/storage.js';
import type {
  AddTorrentInput,
  QbtTorrentFile,
  QbtTorrentInfo,
  TorrentClient,
} from '../src/torrent.js';

const SAVE_PATH = '/downloads';
const GB = 1024 ** 3;
const STALL_MS = 600_000;

interface Torrent {
  progress: number;
  state: string;
}

let tmp: string;
let libraryDir: string;
let torrentsDir: string;
let db: Database.Database;
let library: LibraryStore;
let downloads: Downloads;
let restarted: () => Downloads;
let imports: Imports;
let cleanup: TorrentCleanup;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let qbt: FakeQbt;
let results: IndexerCandidate[];
let searches: number;
let beforeSearch: () => Promise<void>;
let hasSpace: boolean;
let clock: number;
let warnings: string[];

function onDisk(relative: string): boolean {
  return fs.existsSync(path.join(torrentsDir, relative));
}

function read(relative: string): string {
  return fs.readFileSync(path.join(torrentsDir, relative), 'utf8');
}

function write(relative: string, body = 'data'): void {
  const file = path.join(torrentsDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, body);
}

/** Each release downloads into the folder named after its hash. */
const folder = (hash: string): string => `Folder.${hash}`;
const video = (hash: string): string => `${folder(hash)}/movie.mkv`;

class FakeQbt implements TorrentClient {
  readonly torrents = new Map<string, Torrent>();
  readonly added: string[] = [];
  readonly deletes: { hash: string; deleteFiles: boolean }[] = [];
  readonly started: string[] = [];
  /** Releases that share another one's folder. */
  readonly folders = new Map<string, string>();
  /** Releases with no peers for their metadata. */
  readonly noMetadata = new Set<string>();
  refuseDelete = false;
  refuseStop = false;
  /** Stop applies, but its answer never arrives; `refuseStart` too. */
  loseStop = false;
  refuseStart = false;
  down = false;
  beforeDelete: () => Promise<void> = async () => {};
  beforeStop: (hash: string) => Promise<void> = async () => {};

  private root(hash: string): string {
    return this.folders.get(hash) ?? folder(hash);
  }

  async login(): Promise<void> {}
  async forceStart(): Promise<void> {}

  async start(hashes: string | string[]): Promise<void> {
    if (this.refuseStart) throw new Error('refused');
    for (const hash of [hashes].flat()) {
      this.started.push(hash);
      const torrent = this.torrents.get(hash);
      if (torrent?.state === 'stoppedDL') torrent.state = 'downloading';
    }
  }

  async stop(hashes: string | string[]): Promise<void> {
    for (const hash of [hashes].flat()) {
      await this.beforeStop(hash);
      if (this.refuseStop) throw new Error('refused');
      const torrent = this.torrents.get(hash);
      if (torrent) torrent.state = 'stoppedDL';
      if (this.loseStop) throw new Error('socket hang up');
    }
  }

  async addTorrent(input: AddTorrentInput): Promise<string> {
    const hash = input.infoHash as string;
    this.added.push(hash);
    if (!this.noMetadata.has(hash)) write(`${this.root(hash)}/movie.mkv`, hash);
    this.torrents.set(hash, { progress: 0, state: 'downloading' });
    return hash;
  }

  async info(hashes?: string | string[]): Promise<QbtTorrentInfo[]> {
    if (this.down) throw new Error('qbittorrent down');
    const wanted = hashes === undefined ? null : [hashes].flat();
    return [...this.torrents]
      .filter(([hash]) => !wanted || wanted.includes(hash))
      .map(([hash, torrent]) => ({
        hash,
        name: this.root(hash),
        state: torrent.state,
        progress: torrent.progress,
        size: 4 * GB,
        completed: torrent.progress * 4 * GB,
        amount_left: (1 - torrent.progress) * 4 * GB,
        eta: 120,
        save_path: SAVE_PATH,
        content_path: `${SAVE_PATH}/${this.root(hash)}`,
        category: 'movies',
        ratio: 0,
        seeding_time: 0,
      }));
  }

  async files(hash: string): Promise<QbtTorrentFile[]> {
    if (!this.torrents.has(hash) || this.noMetadata.has(hash)) return [];
    return [{ name: `${this.root(hash)}/movie.mkv`, size: 4 * GB }];
  }

  async delete(hashes: string | string[], deleteFiles = false): Promise<void> {
    await this.beforeDelete();
    if (this.refuseDelete) throw new Error('refused');
    for (const hash of [hashes].flat()) {
      this.deletes.push({ hash, deleteFiles });
      this.torrents.delete(hash);
      if (!deleteFiles) continue;
      fs.rmSync(path.join(torrentsDir, this.root(hash)), {
        recursive: true,
        force: true,
      });
    }
  }
}

function candidate(infoHash: string): IndexerCandidate {
  const title = `The.Matrix.1999.1080p.WEB-DL.H.264-${infoHash.toUpperCase()}`;
  const release = parseRelease(title);
  return {
    title,
    found: 'id',
    size: 4 * GB,
    seeders: 10,
    leechers: 0,
    protocol: 'torrent',
    downloadUrl: null,
    magnetUrl: `magnet:?xt=urn:btih:${infoHash}`,
    infoHash,
    indexer: 'Test',
    release,
    score: score({ release, size: 4 * GB, seeders: 10 }, 'auto'),
  };
}

const MATRIX = {
  id: 603,
  title: 'The Matrix',
  imdb_id: 'tt0133093',
  overview: '',
  poster_path: '/matrix.jpg',
  backdrop_path: null,
  vote_average: 8,
  release_date: '1999-03-31',
  original_language: 'en',
  adult: false,
};

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-switch-'));
  libraryDir = path.join(tmp, 'library');
  torrentsDir = path.join(libraryDir, 'torrents');
  fs.mkdirSync(torrentsDir, { recursive: true });
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  qbt = new FakeQbt();
  results = [candidate('aaa'), candidate('bbb'), candidate('ccc')];
  searches = 0;
  beforeSearch = async () => {};
  hasSpace = true;
  clock = 0;
  warnings = [];
  const indexer = {
    search: async () => {
      searches += 1;
      await beforeSearch();
      return results;
    },
  };
  const newDownloads = () =>
    createDownloads({
      library,
      indexer,
      torrent: qbt,
      savePath: SAVE_PATH,
      downloadDir: torrentsDir,
      stallTimeoutMs: STALL_MS,
      now: () => clock,
      sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
      onError: (error) => warnings.push(String(error)),
    });
  downloads = newDownloads();
  restarted = newDownloads;
  cleanup = createTorrentCleanup({
    library,
    torrent: qbt,
    sessionHashes: () => downloads.sessionHashes(),
    libraryDir,
    savePath: SAVE_PATH,
    onWarning: (message) => warnings.push(message),
  });
  imports = createImports({
    library,
    libraryDir,
    torrent: qbt,
    afterReady: (itemId) => cleanup.cleanKept(itemId),
    onWarning: (message) => warnings.push(message),
  });
  app = buildApp({
    auth: createAuth(db, 'secret123'),
    db,
    tmdb: createTmdb({
      baseUrl: 'https://tmdb.test/3',
      apiKey: 'key',
      fetch: async () =>
        new Response(JSON.stringify(MATRIX), {
          headers: { 'content-type': 'application/json' },
        }),
    }),
    indexer,
    defaultProfile: 'auto',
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
    downloads,
    libraryDir,
  });
  await app.ready();
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: 'secret123' },
  });
  cookie = parseCookies(String(login.headers['set-cookie'])).cinema_session;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function request(releaseId?: string) {
  return app.inject({
    method: 'POST',
    url: '/api/library/request',
    payload: releaseId === undefined ? { tmdbId: 603 } : { tmdbId: 603, releaseId },
    headers: { cookie: `cinema_session=${cookie}` },
  });
}

/** The item as `GET /api/library/items` shows it. */
async function shown() {
  const res = await app.inject({
    method: 'GET',
    url: '/api/library/items',
    headers: { cookie: `cinema_session=${cookie}` },
  });
  return res.json().items[0];
}

const item = () => library.findByTmdb(603)!;

async function until(state: string, hash: string): Promise<void> {
  await vi.waitFor(() => {
    expect(item()).toMatchObject({
      mediaState: state,
      selectedInfoHash: hash,
    });
  });
}

/** A movie downloading `hash`, at `progress`. */
async function downloading(hash: string, progress = 0.4): Promise<void> {
  expect((await request(hash)).statusCode).toBe(200);
  await until('downloading', hash);
  set(hash, progress);
  await downloads.pollDownloads();
}

function set(hash: string, progress: number, state = 'downloading'): void {
  Object.assign(qbt.torrents.get(hash) as Torrent, { progress, state });
}

function hold(): { wait: () => Promise<void>; release: () => void } {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait: () => held, release };
}

function kept(): string[] {
  return JSON.parse(item().keptEntries ?? '[]') as string[];
}

const state = (hash: string) => qbt.torrents.get(hash)?.state;

async function listReleases() {
  const res = await app.inject({
    method: 'GET',
    url: '/api/library/releases?tmdbId=603',
    headers: { cookie: `cinema_session=${cookie}` },
  });
  expect(res.statusCode).toBe(200);
  return res.json().releases as {
    id: string;
    name: string;
    previous?: boolean;
    fraction?: number | null;
    current: boolean;
  }[];
}

const previous = async () =>
  (await listReleases())
    .filter((r) => r.previous)
    .map((r) => [r.id, r.fraction]);

function expectUntouched(before: ReturnType<typeof item>): void {
  expect(item()).toEqual(before);
  expect([...qbt.torrents.keys()]).toEqual(['aaa']);
  expect(qbt.added).toEqual(['aaa']);
  expect(qbt.deletes).toEqual([]);
  expect(state('aaa')).not.toBe('stoppedDL');
  expect(read(video('aaa'))).toBe('aaa');
}

describe('switching release while downloading (S3)', () => {
  it('pauses the current torrent and starts the chosen one', async () => {
    await downloading('aaa');

    const res = await request('bbb');

    expect(res.statusCode).toBe(200);
    expect(res.json().item.selectedTitle).toBe(candidate('bbb').title);
    expect(res.json().selected.infoHash).toBe('bbb');
    await until('downloading', 'bbb');
    expect(item()).toMatchObject({ selectedManual: true, error: null });
    expect(qbt.deletes).toEqual([]);
    expect(state('aaa')).toBe('stoppedDL');
    expect(state('bbb')).toBe('downloading');
    expect(read(video('aaa'))).toBe('aaa');
    expect(await shown()).not.toHaveProperty('previousReleases');
    expect(kept()).toEqual([folder('aaa')]);
    expect((await cleanup.preview()).orphans).toEqual([]);
    expect(JSON.stringify(await shown())).not.toContain('magnet');
  });

  it.each([
    ['no releaseId', undefined, 'downloading'],
    ['the same release', 'AAA', 'downloading'],
    ['importing', 'bbb', 'importing'],
    ['ready', 'bbb', 'ready'],
  ] as const)('is a no-op: %s', async (_name, releaseId, state) => {
    await downloading('aaa');
    library.update(item().id, { mediaState: state });
    const before = item();
    const searched = searches;

    const res = await request(releaseId);

    expect(res.statusCode).toBe(200);
    expect(res.json().item.mediaState).toBe(state);
    expect(searches).toBe(searched);
    expectUntouched(before);
  });

  it.each([
    ['an unknown release', 'fff', 404, 'release_not_found', () => {}],
    ['not enough space', 'bbb', 507, 'insufficient_storage', () => {
      hasSpace = false;
    }],
    ['an indexer failure', 'bbb', 500, 'internal', () => {
      beforeSearch = async () => {
        throw new Error('indexer down');
      };
    }],
    ['a refused pause', 'bbb', 502, 'torrent_pause_failed', () => {
      qbt.refuseStop = true;
    }],
    ['a lost answer to the pause', 'bbb', 502, 'torrent_pause_failed', () => {
      qbt.loseStop = true;
    }],
    ['qBittorrent being down', 'bbb', 502, 'torrent_pause_failed', () => {
      qbt.down = true;
    }],
  ] as const)(
    'leaves the running download alone on %s',
    async (_name, releaseId, status, code, arrange) => {
      await downloading('aaa');
      const before = item();
      arrange();

      const res = await request(releaseId);

      expect(res.statusCode).toBe(status);
      expect(res.json()).toEqual({ error: code });
      expectUntouched(before);
      // And it is still being polled.
      qbt.down = false;
      set('aaa', 1, 'uploading');
      await downloads.pollDownloads();
      expect(item().mediaState).toBe('importing');
    },
  );

  it('restarts the old torrent later when it cannot be restarted now', async () => {
    await downloading('aaa');
    qbt.loseStop = true;
    qbt.refuseStart = true;

    expect((await request('bbb')).statusCode).toBe(502);
    expect(state('aaa')).toBe('stoppedDL');
    qbt.refuseStart = false;
    await downloads.pollDownloads();

    expect(state('aaa')).toBe('downloading');
    expect(item()).toMatchObject({
      mediaState: 'downloading',
      selectedInfoHash: 'aaa',
    });
  });

  it('switches nothing when the poll sees it complete during resolution', async () => {
    await downloading('aaa');
    const search = hold();
    beforeSearch = search.wait;
    const pending = request('bbb');
    await vi.waitFor(() => expect(searches).toBe(2));
    set('aaa', 1, 'uploading');
    await downloads.pollDownloads();
    const before = item();
    search.release();

    const res = await pending;

    expect(res.json().item.mediaState).toBe('importing');
    expectUntouched(before);
  });

  it('switches nothing when the torrent is complete but not polled yet', async () => {
    await downloading('aaa');
    set('aaa', 1, 'uploading');
    const before = item();

    const res = await request('bbb');

    expect(res.statusCode).toBe(200);
    expectUntouched(before);
    await downloads.pollDownloads();
    expect(item()).toMatchObject({
      mediaState: 'importing',
      selectedInfoHash: 'aaa',
    });
  });

  it('resumes the paused torrent with no peers and no indexer listing', async () => {
    await downloading('aaa');
    fs.writeFileSync(path.join(torrentsDir, video('aaa')), 'partial');
    await request('bbb');
    await until('downloading', 'bbb');
    // No indexer lists it any more, and nobody would send its metadata.
    results = [candidate('bbb')];
    qbt.noMetadata.add('ccc');

    expect((await listReleases())[0]).toMatchObject({
      id: 'aaa',
      name: candidate('aaa').title,
      previous: true,
      fraction: 0.4,
      current: false,
    });
    const res = await request('aaa');

    expect(res.statusCode).toBe(200);
    expect(res.json().selected.infoHash).toBe('aaa');
    await until('downloading', 'aaa');
    expect(qbt.added).toEqual(['aaa', 'bbb']);
    expect(qbt.deletes).toEqual([]);
    expect(state('aaa')).toBe('downloading');
    expect(state('bbb')).toBe('stoppedDL');
    expect(read(video('aaa'))).toBe('partial');
    expect(await previous()).toEqual([['bbb', 0]]);
  });

  it('offers and resumes previous releases while the indexer fails', async () => {
    await downloading('aaa');
    await request('bbb');
    await until('downloading', 'bbb');
    beforeSearch = async () => {
      throw new Error('indexer down');
    };

    expect((await listReleases()).map((r) => r.id)).toEqual(['aaa']);
    expect((await request('aaa')).statusCode).toBe(200);
    await until('downloading', 'aaa');
    expect(qbt.added).toEqual(['aaa', 'bbb']);
  });

  it('marks a previous release the indexer still lists, once', async () => {
    await downloading('aaa');
    await request('bbb');
    await until('downloading', 'bbb');

    const releases = await listReleases();

    expect(releases.map((r) => r.id)).toEqual(['aaa', 'bbb', 'ccc']);
    expect(releases[0]).toMatchObject({ previous: true, fraction: 0.4 });
    expect(releases[1]).toMatchObject({ current: true });
  });

  it('keeps every release of a double switch and returns to the first', async () => {
    await downloading('aaa');
    await request('bbb');
    await until('downloading', 'bbb');
    set('bbb', 0.2);
    await downloads.pollDownloads();
    await request('ccc');
    await until('downloading', 'ccc');
    expect(await previous()).toEqual([
      ['aaa', 0.4],
      ['bbb', 0.2],
    ]);

    await request('aaa');
    await until('downloading', 'aaa');

    expect(qbt.added).toEqual(['aaa', 'bbb', 'ccc']);
    expect(qbt.deletes).toEqual([]);
    expect(['aaa', 'bbb', 'ccc'].map(state)).toEqual([
      'downloading',
      'stoppedDL',
      'stoppedDL',
    ]);
    expect((await cleanup.preview()).orphans).toEqual([]);
  });

  it('adds a previous release again when its torrent is gone', async () => {
    await downloading('aaa');
    await request('bbb');
    await until('downloading', 'bbb');
    qbt.torrents.delete('aaa');
    results = [];

    await request('aaa');
    await until('downloading', 'aaa');

    expect(qbt.added).toEqual(['aaa', 'bbb', 'aaa']);
    expect(item().selectedMagnetUrl).toBeNull();
  });

  it('returns to a release mostly on disk even without free space', async () => {
    await downloading('aaa', 0.6);
    await request('bbb');
    await until('downloading', 'bbb');
    hasSpace = false;

    expect((await request('ccc')).statusCode).toBe(507);
    expect((await request('aaa')).statusCode).toBe(200);
    await until('downloading', 'aaa');
  });

  it('neither loses nor resumes the paused releases after a restart', async () => {
    await downloading('aaa');
    await request('bbb');
    await until('downloading', 'bbb');
    const started = qbt.started.length;

    downloads = restarted();
    clock += STALL_MS;
    await downloads.pollDownloads();
    clock += STALL_MS;
    await downloads.pollDownloads();

    expect(state('aaa')).toBe('stoppedDL');
    expect(qbt.started.length).toBe(started);
    expect(qbt.deletes).toEqual([]);
    expect((await cleanup.preview()).orphans).toEqual([]);
    expect(await previous()).toEqual([['aaa', 0.4]]);
  });

  it('drops a replaced release that never got metadata', async () => {
    await downloading('aaa');
    qbt.noMetadata.add('bbb');
    await request('bbb');
    await vi.waitFor(() => expect(qbt.added).toContain('bbb'));

    await request('ccc');
    await until('downloading', 'ccc');

    await vi.waitFor(() => expect(qbt.torrents.has('bbb')).toBe(false));
    expect(await previous()).toEqual([['aaa', 0.4]]);
  });

  it('keeps a download when a plain request meets an automatic retry', async () => {
    library.create({ tmdbId: 603, title: 'The Matrix', year: 1999 });
    library.update(item().id, { mediaState: 'stalled' });
    const search = hold();
    beforeSearch = search.wait;
    const pending = request();
    await vi.waitFor(() => expect(searches).toBe(1));
    library.update(item().id, { mediaState: 'stalled' });
    search.release();

    const res = await pending;

    expect(res.json().selected).toBeDefined();
    await vi.waitFor(() => expect(item().mediaState).toBe('downloading'));
  });

  it.each([
    ['the same release twice', 'bbb', 200],
    ['two different releases', 'ccc', 409],
  ] as const)('switches once on %s', async (_name, second, status) => {
    await downloading('aaa');
    const removal = hold();
    qbt.beforeStop = (hash) =>
      hash === 'aaa' ? removal.wait() : Promise.resolve();
    const first = request('bbb');
    await vi.waitFor(() => expect(searches).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const other = await request(second);
    removal.release();

    expect((await first).statusCode).toBe(200);
    expect(other.statusCode).toBe(status);
    await until('downloading', 'bbb');
    expect(qbt.added).toEqual(['aaa', 'bbb']);
    expect(qbt.deletes).toEqual([]);
    expect(state('aaa')).toBe('stoppedDL');
  });

  it.each([
    ['finish', 1, 'uploading'],
    ['stall', 0.4, 'stalledDL'],
  ] as const)(
    'does not let a concurrent poll %s the replaced run',
    async (_name, progress, state) => {
      results = [candidate('aaa'), candidate('bbb'), candidate('ccc')];
      expect((await request()).statusCode).toBe(200);
      await vi.waitFor(() => expect(item().mediaState).toBe('downloading'));
      const current = item().selectedInfoHash as string;
      set(current, 0.4, 'stalledDL');
      await downloads.pollDownloads();
      const target = current === 'bbb' ? 'ccc' : 'bbb';
      const removal = hold();
      qbt.beforeStop = (hash) =>
        hash === current ? removal.wait() : Promise.resolve();
      const pending = request(target);
      await vi.waitFor(() => expect(searches).toBe(2));
      await new Promise((resolve) => setTimeout(resolve, 20));
      clock += STALL_MS;
      set(current, progress, state);
      const before = item();

      await downloads.pollDownloads();

      expect(item()).toEqual(before);
      removal.release();
      await pending;
      await until('downloading', target);
      expect(qbt.added).toEqual([current, target]);
    },
  );

  it('refuses a switch while a stalled torrent is being removed', async () => {
    expect((await request()).statusCode).toBe(200);
    await vi.waitFor(() => expect(item().mediaState).toBe('downloading'));
    const current = item().selectedInfoHash as string;
    set(current, 0.4, 'stalledDL');
    await downloads.pollDownloads();
    const removal = hold();
    qbt.beforeDelete = removal.wait;
    clock += STALL_MS;
    const poll = downloads.pollDownloads();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const before = item();

    const res = await request(current === 'bbb' ? 'ccc' : 'bbb');

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'download_busy' });
    expect(item()).toEqual(before);
    removal.release();
    await poll;
  });

  it('keeps the data of a release replaced while it is still searching', async () => {
    await downloading('aaa');
    const check = hold();
    qbt.beforeStop = (hash) => (hash === 'bbb' ? check.wait() : Promise.resolve());
    await request('bbb');
    await vi.waitFor(() => expect(qbt.added).toContain('bbb'));
    expect(item().mediaState).toBe('searching');

    await request('ccc');
    await until('downloading', 'ccc');
    check.release();

    await vi.waitFor(() => expect(state('bbb')).toBe('stoppedDL'));
    expect(qbt.deletes).toEqual([]);
    expect(await previous()).toEqual([
      ['aaa', 0.4],
      ['bbb', 0],
    ]);
    expect(read(video('bbb'))).toBe('bbb');
    expect(kept().sort()).toEqual([folder('aaa'), folder('bbb')]);
    expect((await cleanup.preview()).orphans).toEqual([]);
  });
});

/** Finish `hash`, then import it. */
async function complete(hash: string): Promise<void> {
  set(hash, 1, 'uploading');
  await downloads.pollDownloads();
  expect(item().mediaState).toBe('importing');
}

async function switched(): Promise<void> {
  await downloading('aaa');
  await request('bbb');
  await until('downloading', 'bbb');
}

describe('a paused release that a plain Download resumes (S3)', () => {
  it.each([0.988, 0])('is paused again when it stalls at %s', async (at) => {
    await downloading('aaa', at);
    await request('bbb');
    await until('downloading', 'bbb');
    library.update(item().id, { mediaState: 'rejected', error: 'executable' });
    results = [candidate('aaa')];

    await request();
    await until('downloading', 'aaa');
    set('aaa', at, 'stalledDL');
    await downloads.pollDownloads();
    clock += STALL_MS;
    await downloads.pollDownloads();

    expect(item().mediaState).toBe('stalled');
    expect(qbt.torrents.get('aaa')?.state).toBe('stoppedDL');
    expect(read(video('aaa'))).toBe('aaa');
    expect((await cleanup.preview()).orphans.map((o) => o.name)).not.toContain(
      folder('aaa'),
    );
  });
});

describe('old files go when the new one is ready (S4)', () => {
  it('deletes only the recorded entries, once ready', async () => {
    await switched();
    write('Unrelated/file.mkv');
    await complete('bbb');
    // Until then they stay, and no cleanup lists them.
    expect(kept()).toEqual([folder('aaa')]);
    expect((await cleanup.preview()).orphans.map((o) => o.name)).toEqual([
      'Unrelated',
    ]);

    await imports.pollImports();

    expect(item()).toMatchObject({ mediaState: 'ready', keptEntries: null });
    expect(onDisk(folder('aaa'))).toBe(false);
    expect(item().previousReleases).toBeNull();
    expect(qbt.deletes).toEqual([{ hash: 'aaa', deleteFiles: false }]);
    expect(read(video('bbb'))).toBe('bbb');
    expect(onDisk('Unrelated/file.mkv')).toBe(true);
    expect(fs.existsSync(item().filePath as string)).toBe(true);
    expect([...qbt.torrents.keys()]).toEqual(['bbb']);
  });

  it('removes every previous release, keeping a torrent another movie needs', async () => {
    await switched();
    await request('ccc');
    await until('downloading', 'ccc');
    const other = library.create({ tmdbId: 1, title: 'Other' });
    library.update(other.id, {
      mediaState: 'downloading',
      selectedInfoHash: 'bbb',
    });
    await complete('ccc');

    await imports.importDownload(item().id);

    expect(item()).toMatchObject({
      mediaState: 'ready',
      keptEntries: null,
      previousReleases: null,
    });
    expect([...qbt.torrents.keys()].sort()).toEqual(['bbb', 'ccc']);
    expect(onDisk(folder('aaa'))).toBe(false);
    expect(onDisk(video('bbb'))).toBe(true);
    expect(onDisk(video('ccc'))).toBe(true);
  });

  it('keeps an entry another needed torrent shares', async () => {
    await switched();
    qbt.folders.set('ddd', folder('aaa'));
    await qbt.addTorrent({ infoHash: 'ddd' });
    const other = library.create({ tmdbId: 1, title: 'Other' });
    library.update(other.id, {
      mediaState: 'downloading',
      selectedInfoHash: 'ddd',
    });
    await complete('bbb');

    await imports.importDownload(item().id);

    expect(item()).toMatchObject({ mediaState: 'ready', keptEntries: null });
    expect(onDisk(video('aaa'))).toBe(true);
    expect(qbt.torrents.has('ddd')).toBe(true);
  });

  it('stays ready and leaves the leftovers when the cleanup fails', async () => {
    await switched();
    await complete('bbb');
    qbt.down = true;

    await imports.pollImports();

    expect(item()).toMatchObject({
      mediaState: 'ready',
      error: null,
      keptEntries: null,
    });
    expect(onDisk(video('aaa'))).toBe(true);
    expect(warnings.join()).toContain('cleanup');
    qbt.down = false;
    expect((await cleanup.preview()).orphans.map((o) => o.name)).toEqual([
      folder('aaa'),
    ]);
  });
});

describe('removing a movie with paused releases', () => {
  const removal = () =>
    createRemoval({ library, torrent: qbt, libraryDir });

  it.each([
    ['fully', {}],
    ['keeping its subtitles', { deleteDownloadedSubtitles: false }],
  ])('removes their torrents too, %s', async (_name, selection) => {
    await switched();
    if ('deleteDownloadedSubtitles' in selection) {
      const track = path.join(libraryDir, 'media', 'movies', 'kept.srt');
      fs.mkdirSync(path.dirname(track), { recursive: true });
      fs.writeFileSync(track, 'x');
      library.replaceTracks(item().id, 'opensubtitles', [
        { language: 'es', path: track, source: 'opensubtitles' },
      ]);
    }

    await removal().remove(item().id, selection);

    expect(qbt.deletes).toContainEqual({ hash: 'aaa', deleteFiles: true });
    expect(qbt.torrents.size).toBe(0);
    expect(onDisk(video('aaa'))).toBe(false);
    const left = library.findByTmdb(603);
    expect(left?.previousReleases ?? null).toBeNull();
  });

  it('keeps a torrent another movie needs', async () => {
    await switched();
    const other = library.create({ tmdbId: 1, title: 'Other' });
    library.update(other.id, {
      mediaState: 'downloading',
      selectedInfoHash: 'aaa',
    });

    await removal().remove(item().id);

    expect([...qbt.torrents.keys()]).toEqual(['aaa']);
    expect(onDisk(video('aaa'))).toBe(true);
  });
});

describe('waiting for peers (S2)', () => {
  async function poll(at: number, progress: number, state: string) {
    clock = at;
    set('aaa', progress, state);
    await downloads.pollDownloads();
    return (await shown()).progress;
  }

  it('says so after 60 s without data, until data arrives', async () => {
    await downloading('aaa');

    expect(await poll(1_000, 0.4, 'stalledDL')).not.toHaveProperty('waiting');
    expect(await poll(60_999, 0.4, 'stalledDL')).not.toHaveProperty('waiting');
    expect(await poll(61_000, 0.4, 'stalledDL')).toMatchObject({
      waiting: 'peers',
      etaSeconds: null,
      fraction: 0.4,
    });
    expect(item().mediaState).toBe('downloading');

    // Data arrived, even if the state still says stalled: start over.
    expect(await poll(70_000, 0.5, 'stalledDL')).not.toHaveProperty('waiting');
    expect(await poll(130_000, 0.5, 'stalledDL')).toMatchObject({
      waiting: 'peers',
    });
    const back = await poll(131_000, 0.5, 'downloading');
    expect(back).not.toHaveProperty('waiting');
    expect(back.etaSeconds).toBe(120);
    expect(await poll(140_000, 0.5, 'stalledDL')).not.toHaveProperty('waiting');
  });

  it('says queued right away', async () => {
    await downloading('aaa');

    expect(await poll(0, 0.4, 'queuedDL')).toMatchObject({
      waiting: 'queued',
      etaSeconds: null,
    });
    expect(item().mediaState).toBe('downloading');
    expect(await poll(1, 0.4, 'downloading')).not.toHaveProperty('waiting');
  });
});
