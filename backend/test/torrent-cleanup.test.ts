import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import {
  createLibrary,
  type LibraryStore,
  type UpdateItemInput,
} from '../src/library.js';
import { createAuth } from '../src/auth.js';
import { buildApp } from '../src/app.js';
import { createSettings } from '../src/settings.js';
import { createStorage, type Storage } from '../src/storage.js';
import { createCapabilities } from '../src/capabilities.js';
import { createTorrentCleanup } from '../src/torrent-cleanup.js';
import type {
  QbtTorrentFile,
  QbtTorrentInfo,
  TorrentClient,
} from '../src/torrent.js';

const SAVE_PATH = '/downloads';
const ADMIN_PASSWORD = 'secret123';

let tmp: string;
let libraryDir: string;
let torrentsDir: string;
let db: Database.Database;
let library: LibraryStore;
let sessions: string[];
let qbt: FakeQbt;
let nextTmdb: number;

class FakeQbt {
  torrents: Partial<QbtTorrentInfo>[] = [];
  fileLists = new Map<string, QbtTorrentFile[]>();
  deletes: { hashes: string | string[]; deleteFiles: boolean }[] = [];
  down = false;
  filesDown = false;
  failDelete = new Set<string>();
  /** Runs while qBittorrent is being asked, as a concurrent download would. */
  onInfo: () => void = () => {};

  async info(): Promise<QbtTorrentInfo[]> {
    this.onInfo();
    if (this.down) throw new Error('qbittorrent down');
    return this.torrents.map((entry) => ({
      name: '',
      category: 'movies',
      content_path: '',
      save_path: SAVE_PATH,
      ...entry,
    })) as QbtTorrentInfo[];
  }

  async files(hash: string): Promise<QbtTorrentFile[]> {
    if (this.filesDown) throw new Error('qbittorrent down');
    return this.fileLists.get(hash) ?? [];
  }

  async delete(hashes: string | string[], deleteFiles = false): Promise<void> {
    if (this.failDelete.has(String(hashes))) throw new Error('refused');
    this.deletes.push({ hashes, deleteFiles });
    this.torrents = this.torrents.filter((t) => t.hash !== hashes);
  }
}

function write(relative: string, body = 'x'): string {
  const file = path.join(torrentsDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}

function exists(relative: string): boolean {
  return fs.existsSync(path.join(torrentsDir, relative));
}

function addTorrent(
  hash: string,
  entry: string,
  extra: Partial<QbtTorrentInfo> = {},
): void {
  qbt.torrents.push({
    hash,
    name: entry,
    content_path: `${SAVE_PATH}/${entry}`,
    ...extra,
  });
}

function addItem(patch: UpdateItemInput, title = 'Film'): number {
  nextTmdb += 1;
  const created = library.create({ tmdbId: nextTmdb, title });
  library.update(created.id, patch);
  return created.id;
}

function service(storage?: Pick<Storage, 'invalidate'>) {
  return createTorrentCleanup({
    library,
    torrent: qbt as unknown as TorrentClient,
    sessionHashes: () => sessions,
    libraryDir,
    savePath: SAVE_PATH,
    storage,
  });
}

async function names(): Promise<string[]> {
  return (await service().preview()).orphans.map((o) => o.name).sort();
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-cleanup-'));
  libraryDir = path.join(tmp, 'library');
  torrentsDir = path.join(libraryDir, 'torrents');
  fs.mkdirSync(torrentsDir, { recursive: true });
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  sessions = [];
  qbt = new FakeQbt();
  nextTmdb = 0;
});

afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('S1/S2: what is protected', () => {
  it('lists an entry nothing covers', async () => {
    write('Old/a.mkv');
    write('loose.mkv');
    expect(await names()).toEqual(['Old', 'loose.mkv']);
  });

  it('has nothing to list without a torrents directory', async () => {
    fs.rmSync(torrentsDir, { recursive: true });
    expect(await service().preview()).toEqual({
      orphans: [],
      reclaimableBytes: 0,
      unresolvedPartials: [],
    });
  });

  it.each([
    ['selected', { selectedInfoHash: 'AAA', mediaState: 'ready' }],
    ['upgrade', { upgradeInfoHash: 'AAA', mediaState: 'ready' }],
    ['partial (unfinished)', { partialInfoHash: 'AAA', mediaState: 'stalled' }],
    ['archived selected', { selectedInfoHash: 'AAA', archivedAt: 5 }],
  ] as const)('protects the torrent of the %s hash', async (_l, patch) => {
    write('Film/a.mkv');
    addTorrent('aaa', 'Film');
    addItem(patch);
    expect(await names()).toEqual([]);
  });

  it('does not protect the partial hash of a ready item', async () => {
    write('Film/a.mkv');
    addTorrent('aaa', 'Film');
    addItem({ partialInfoHash: 'aaa', mediaState: 'ready' });
    const report = await service().preview();
    expect(report.orphans).toEqual([{ name: 'Film', bytes: 1, active: true }]);
  });

  it('protects a torrent of a live session', async () => {
    write('Film/a.mkv');
    addTorrent('aaa', 'Film');
    sessions = ['AAA'];
    expect(await names()).toEqual([]);
  });

  it('reads the hashes after qBittorrent, so a new session counts', async () => {
    write('Film/a.mkv');
    addTorrent('aaa', 'Film');
    qbt.onInfo = () => {
      sessions = ['aaa'];
    };
    expect(await names()).toEqual([]);
  });

  it('never lists an entry that appears while qBittorrent is asked', async () => {
    qbt.onInfo = () => {
      write('New/a.mkv');
    };
    expect(await names()).toEqual([]);
  });

  it.each(['tv', ''])('protects a torrent of category "%s"', async (cat) => {
    write('Show/a.mkv');
    addTorrent('bbb', 'Show', { category: cat });
    expect(await names()).toEqual([]);
  });

  it('takes the first segment of a nested content_path', async () => {
    write('Pack/inner/a.mkv');
    addTorrent('aaa', 'Pack/inner/a.mkv', { name: 'other' });
    sessions = ['aaa'];
    expect(await names()).toEqual([]);
  });

  it.each(['', SAVE_PATH, `${SAVE_PATH}/`])(
    'uses the files and the name when content_path is "%s"',
    async (contentPath) => {
      write('one.mkv');
      write('Two/b.mkv');
      write('Named/c.mkv');
      addTorrent('aaa', 'Named', { content_path: contentPath });
      qbt.fileLists.set('aaa', [
        { name: 'one.mkv', size: 1 },
        { name: 'Two/b.mkv', size: 1 },
      ]);
      sessions = ['aaa'];
      expect(await names()).toEqual([]);
    },
  );

  it('protects by name and files a needed torrent stored elsewhere', async () => {
    write('Film/a.mkv');
    addTorrent('aaa', 'Film', { content_path: '/incomplete/Film' });
    sessions = ['aaa'];
    expect(await names()).toEqual([]);
  });

  it.each([
    ['on disk', 'Film.mkv.!qB', 'Film.mkv'],
    ['in qBittorrent', 'Film.mkv', 'Film.mkv.!qB'],
  ])('ignores a trailing .!qB %s', async (_l, disk, content) => {
    write(disk);
    addTorrent('aaa', content);
    sessions = ['aaa'];
    expect(await names()).toEqual([]);
  });

  it('protects the parts file of a needed torrent', async () => {
    const hash = 'a'.repeat(40);
    write(`.${hash}.parts`);
    addTorrent(hash, 'Film');
    sessions = [hash];
    expect(await names()).toEqual([]);
  });

  it.each(['downloadPath', 'upgradeDownloadPath'] as const)(
    'protects the entry of %s',
    async (field) => {
      write('Film/sub/a.mkv');
      addItem({ [field]: `${torrentsDir}/Film/sub/a.mkv` });
      expect(await names()).toEqual([]);
    },
  );

  it('protects the recorded entries of kept partial data', async () => {
    write('Folder.X/a.mkv');
    addItem({
      mediaState: 'stalled',
      partialInfoHash: 'gone',
      partialTitle: 'Another name',
      keptEntries: JSON.stringify(['Folder.X']),
    });
    const report = await service().preview();
    expect(report.orphans).toEqual([]);
    expect(report.unresolvedPartials).toEqual([]);
  });

  it('matches an older row by its normalised title', async () => {
    write('Hansel.and.Gretel.2007.x264.DTS-WAF/a.mkv');
    addItem({
      mediaState: 'stalled',
      partialInfoHash: 'gone',
      partialTitle: 'hansel and GRETEL (2007) x264 [DTS] WAF',
    });
    const report = await service().preview();
    expect(report.orphans).toEqual([]);
    expect(report.unresolvedPartials).toEqual([]);
  });

  it('matches a single-file partial despite its extension', async () => {
    write('Some.Movie.2001.mkv.!qB');
    addItem({
      mediaState: 'failed',
      partialInfoHash: 'gone',
      partialTitle: 'Some Movie 2001',
    });
    expect(await names()).toEqual([]);
  });

  it('warns about an older partial nothing matches', async () => {
    write('Unrelated/a.mkv');
    addItem(
      { mediaState: 'stalled', partialInfoHash: 'gone', partialTitle: 'Lost' },
      'My Movie',
    );
    const report = await service().preview();
    expect(report.unresolvedPartials).toEqual(['My Movie']);
    expect(report.orphans.map((o) => o.name)).toEqual(['Unrelated']);
  });

  it('does not warn when the partial torrent is in qBittorrent', async () => {
    addTorrent('aaa', 'Elsewhere');
    addItem({
      mediaState: 'stalled',
      partialInfoHash: 'AAA',
      partialTitle: 'Lost',
    });
    expect((await service().preview()).unresolvedPartials).toEqual([]);
  });

  it('ignores the partial fields of a ready item', async () => {
    write('Kept/a.mkv');
    addItem({
      mediaState: 'ready',
      partialInfoHash: 'gone',
      partialTitle: 'Kept',
      keptEntries: JSON.stringify(['Kept']),
    });
    const report = await service().preview();
    expect(report.orphans.map((o) => o.name)).toEqual(['Kept']);
    expect(report.unresolvedPartials).toEqual([]);
  });
});

describe('S4: preview', () => {
  it('sorts by size, marks active ones and skips hard links', async () => {
    write('Small/a', 'x'.repeat(10));
    const big = write('Big/a', 'x'.repeat(100));
    write('Big/b', 'x'.repeat(5));
    fs.mkdirSync(path.join(libraryDir, 'media'));
    fs.linkSync(big, path.join(libraryDir, 'media', 'a.mkv'));
    addTorrent('aaa', 'Small');

    expect(await service().preview()).toEqual({
      orphans: [
        { name: 'Big', bytes: 105, active: false },
        { name: 'Small', bytes: 10, active: true },
      ],
      reclaimableBytes: 15,
      unresolvedPartials: [],
    });
    expect(qbt.deletes).toEqual([]);
    expect(exists('Big/a') && exists('Small/a')).toBe(true);
  });
});

describe('S3: fail closed', () => {
  it.each(['down', 'filesDown'] as const)(
    'deletes nothing when %s',
    async (flag) => {
      write('Old/a');
      addTorrent('aaa', 'Old', { content_path: '' });
      qbt[flag] = true;

      await expect(service().preview()).rejects.toThrow('unavailable');
      await expect(service().clean(['Old'])).rejects.toThrow('unavailable');
      expect(exists('Old/a')).toBe(true);
      expect(qbt.deletes).toEqual([]);
    },
  );

  it('deletes nothing when the library cannot be read', async () => {
    write('Old/a');
    db.close();
    await expect(service().clean(['Old'])).rejects.toThrow('unavailable');
    expect(exists('Old/a')).toBe(true);
    db = new Database(':memory:');
  });

  it('stops deleting when a lookup fails midway', async () => {
    write('One/a');
    write('Two/a');
    let calls = 0;
    qbt.onInfo = () => {
      calls += 1;
      // The first lookup, then one per name.
      if (calls > 2) qbt.down = true;
    };
    const result = await service().clean(['One', 'Two']);
    expect(result.deleted).toEqual(['One']);
    expect(result.failed).toEqual(['Two']);
    expect(exists('Two/a')).toBe(true);
  });
});

describe('S5: cleaning', () => {
  it('deletes only the named orphans and drops the size cache', async () => {
    write('Old/deep/a', 'xxx');
    write('loose.mkv', 'xx');
    write('Stays/a');
    let invalidated = 0;
    const result = await service({
      invalidate: () => {
        invalidated += 1;
      },
    }).clean(['Old', 'loose.mkv']);

    expect(result).toEqual({
      deleted: ['Old', 'loose.mkv'],
      failed: [],
      freedBytes: 5,
    });
    expect(exists('Old')).toBe(false);
    expect(exists('loose.mkv')).toBe(false);
    expect(exists('Stays/a')).toBe(true);
    expect(invalidated).toBe(1);
  });

  it('removes unneeded torrents first, without their files', async () => {
    write('Old/a');
    addTorrent('aaa', 'Old');
    addTorrent('bbb', 'Old');
    const result = await service().clean(['Old']);
    expect(result.deleted).toEqual(['Old']);
    expect(qbt.deletes).toEqual([
      { hashes: 'aaa', deleteFiles: false },
      { hashes: 'bbb', deleteFiles: false },
    ]);
    expect(exists('Old')).toBe(false);
  });

  it('leaves the other entries of a torrent that reaches beyond one', async () => {
    write('one.mkv');
    write('two.mkv');
    addTorrent('aaa', 'rootless', { content_path: SAVE_PATH });
    qbt.fileLists.set('aaa', [
      { name: 'one.mkv', size: 1 },
      { name: 'two.mkv', size: 1 },
    ]);
    await service().clean(['one.mkv']);
    expect(qbt.deletes).toEqual([{ hashes: 'aaa', deleteFiles: false }]);
    expect(exists('one.mkv')).toBe(false);
    expect(exists('two.mkv')).toBe(true);
  });

  it('leaves alone a torrent whose entry differs only in case', async () => {
    write('film.mkv');
    addTorrent('aaa', 'FILM.mkv');
    await service().clean(['film.mkv']);
    // Deleting it with files could remove another entry on Linux.
    expect(qbt.deletes).toEqual([]);
  });

  it('never asks qBittorrent to delete files outside torrents', async () => {
    write('Old/a');
    addTorrent('aaa', 'Old', { content_path: '/incomplete/Old' });
    expect((await service().clean(['Old'])).deleted).toEqual(['Old']);
    // Its data is elsewhere: the torrent uses no entry and is left alone.
    expect(qbt.deletes).toEqual([]);
  });

  it('keeps an entry whose torrent cannot be removed, and goes on', async () => {
    write('Locked/a');
    write('Free/a');
    addTorrent('aaa', 'Locked');
    qbt.failDelete.add('aaa');
    const result = await service().clean(['Locked', 'Free']);
    expect(result).toEqual({
      deleted: ['Free'],
      failed: ['Locked'],
      freedBytes: 1,
    });
    expect(exists('Locked/a')).toBe(true);
    expect(exists('Free')).toBe(false);
  });

  it('refuses names that are not orphans and leaves them alone', async () => {
    write('Needed/a');
    addTorrent('aaa', 'Needed');
    sessions = ['aaa'];
    const media = path.join(libraryDir, 'media', 'movies', 'F', 'F.mkv');
    fs.mkdirSync(path.dirname(media), { recursive: true });
    fs.writeFileSync(media, 'm');
    const bad = [
      'Needed',
      '../media',
      '..',
      '.',
      'missing',
      'Needed/a',
      media,
    ];

    const result = await service().clean(bad);

    expect(result).toEqual({ deleted: [], failed: bad, freedBytes: 0 });
    expect(exists('Needed/a')).toBe(true);
    expect(fs.readFileSync(media, 'utf8')).toBe('m');
    expect(qbt.deletes).toEqual([]);
  });

  it('keeps an entry that became needed during the run', async () => {
    write('One/a');
    write('Two/a');
    addTorrent('aaa', 'One');
    qbt.delete = async () => {
      addItem({ downloadPath: `${torrentsDir}/Two` });
    };
    const result = await service().clean(['One', 'Two']);
    expect(result.failed).toEqual(['Two']);
    expect(exists('Two/a')).toBe(true);
  });

  it('never follows a symlink', async () => {
    const outside = path.join(libraryDir, 'media', 'movies');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'keep.mkv'), 'k');
    fs.symlinkSync(outside, path.join(torrentsDir, 'link'), 'junction');
    write('Old/a');
    fs.symlinkSync(outside, path.join(torrentsDir, 'Old', 'in'), 'junction');

    expect(await names()).toEqual(['Old']);
    const result = await service().clean(['link', 'Old']);

    expect(result.deleted).toEqual(['Old']);
    expect(result.failed).toEqual(['link']);
    expect(fs.readFileSync(path.join(outside, 'keep.mkv'), 'utf8')).toBe('k');
  });

  it('refuses everything when torrents itself points at media', async () => {
    const media = path.join(libraryDir, 'media');
    fs.mkdirSync(path.join(media, 'movies'), { recursive: true });
    fs.writeFileSync(path.join(media, 'movies', 'keep.mkv'), 'k');
    fs.rmSync(torrentsDir, { recursive: true });
    fs.symlinkSync(media, torrentsDir, 'junction');

    const result = await service().clean(['movies']);

    expect(result.deleted).toEqual([]);
    expect(fs.existsSync(path.join(media, 'movies', 'keep.mkv'))).toBe(true);
  });
});

describe('S4/S6: API', () => {
  let app: ReturnType<typeof buildApp>;
  let cookie: string;

  beforeEach(async () => {
    const settings = createSettings(db);
    const storage = createStorage({
      libraryDir,
      settings,
      minFreeGbDefault: 0,
      statfs: () => ({ bsize: 1, blocks: 100, bfree: 50 }),
    });
    app = buildApp({
      auth: createAuth(db, ADMIN_PASSWORD),
      db,
      settings,
      storage,
      capabilities: createCapabilities({ settings, hardwareTranscode: false }),
      torrentCleanup: service(storage),
    });
    await app.ready();
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: ADMIN_PASSWORD },
    });
    const set = login.headers['set-cookie'];
    cookie = Array.isArray(set) ? set[0] : (set as string);
  });

  const get = (url: string) =>
    app.inject({ method: 'GET', url, headers: { cookie } });
  const clean = (payload: string) =>
    app.inject({
      method: 'POST',
      url: '/api/storage/orphans/clean',
      headers: { cookie, 'content-type': 'application/json' },
      payload,
    });

  it('requires a session on both routes and deletes nothing', async () => {
    write('Old/a');
    const list = await app.inject({
      method: 'GET',
      url: '/api/storage/orphans',
    });
    const post = await app.inject({
      method: 'POST',
      url: '/api/storage/orphans/clean',
      payload: { names: ['Old'] },
    });
    expect([list.statusCode, post.statusCode]).toEqual([401, 401]);
    expect(exists('Old/a')).toBe(true);
  });

  it('lists, cleans and reports the new sizes at once', async () => {
    write('Old/a', 'xxxx');
    expect((await get('/api/storage')).json().torrentsBytes).toBe(4);
    expect((await get('/api/storage/orphans')).json()).toEqual({
      orphans: [{ name: 'Old', bytes: 4, active: false }],
      reclaimableBytes: 4,
      unresolvedPartials: [],
    });

    const res = await clean(JSON.stringify({ names: ['Old'] }));

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      deleted: ['Old'],
      failed: [],
      freedBytes: 4,
    });
    expect((await get('/api/storage')).json().torrentsBytes).toBe(0);
  });

  it.each([
    '{}',
    '{"names":[]}',
    '{"names":"Old"}',
    '{"names":[1]}',
    '{"names":[""]}',
    'null',
    '{nope',
  ])('rejects the body %s', async (payload) => {
    write('Old/a');
    const res = await clean(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
    expect(exists('Old/a')).toBe(true);
  });

  it('answers 503 when qBittorrent is unreachable', async () => {
    write('Old/a');
    qbt.down = true;
    for (const res of [
      await get('/api/storage/orphans'),
      await clean('{"names":["Old"]}'),
    ]) {
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: 'unavailable' });
    }
    expect(exists('Old/a')).toBe(true);
  });
});
