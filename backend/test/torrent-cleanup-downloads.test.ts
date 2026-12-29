/**
 * The orphan cleanup against the real download orchestrator: a fake
 * qBittorrent that writes and deletes files in a temp directory.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import { createLibrary, type LibraryStore } from '../src/library.js';
import { createDownloads, type Downloads } from '../src/downloads.js';
import { createTorrentCleanup } from '../src/torrent-cleanup.js';
import type { Indexer, IndexerCandidate } from '../src/indexer.js';
import { parseRelease } from '../src/release.js';
import { score } from '../src/quality.js';
import type {
  AddTorrentInput,
  QbtTorrentFile,
  QbtTorrentInfo,
  TorrentClient,
} from '../src/torrent.js';

const SAVE_PATH = '/downloads';
const GB = 1024 ** 3;
const STALL_MS = 1_000;

interface Release {
  /** Root folder; `null` = the files lie directly in the save path. */
  root: string | null;
  files: string[];
}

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
let qbt: FakeQbt;
let results: IndexerCandidate[];
let warnings: string[];
let clock: number;

function onDisk(relative: string): boolean {
  return fs.existsSync(path.join(torrentsDir, relative));
}

function write(relative: string, body = 'data'): void {
  const file = path.join(torrentsDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, body);
}

class FakeQbt implements TorrentClient {
  readonly releases = new Map<string, Release>();
  readonly torrents = new Map<string, Torrent>();
  readonly deletes: { hash: string; deleteFiles: boolean }[] = [];
  refuseDelete = new Set<string>();
  filesDown = false;
  down = false;
  beforeDelete: () => Promise<void> = async () => {};

  private relative(release: Release): string[] {
    return release.files.map((file) =>
      release.root ? `${release.root}/${file}` : file,
    );
  }

  async login(): Promise<void> {}
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  async forceStart(): Promise<void> {}

  async addTorrent(input: AddTorrentInput): Promise<string> {
    const hash = input.infoHash as string;
    const release = this.releases.get(hash) as Release;
    for (const file of this.relative(release)) write(file);
    this.torrents.set(hash, { progress: 0, state: 'downloading' });
    return hash;
  }

  async info(hashes?: string | string[]): Promise<QbtTorrentInfo[]> {
    if (this.down) {
      throw Object.assign(new Error(`cannot read ${tmp}`), {
        code: 'ECONNREFUSED',
      });
    }
    const wanted = hashes === undefined ? null : [hashes].flat();
    return [...this.torrents]
      .filter(([hash]) => !wanted || wanted.includes(hash))
      .map(([hash, torrent]) => {
        const release = this.releases.get(hash) as Release;
        const top =
          release.root ??
          (release.files.length === 1 ? release.files[0] : null);
        return {
          hash,
          name: release.root ?? release.files[0],
          state: torrent.state,
          progress: torrent.progress,
          size: 4 * GB,
          completed: torrent.progress * 4 * GB,
          amount_left: (1 - torrent.progress) * 4 * GB,
          eta: 0,
          save_path: SAVE_PATH,
          content_path: top ? `${SAVE_PATH}/${top}` : SAVE_PATH,
          category: 'movies',
          ratio: 0,
          seeding_time: 0,
        };
      });
  }

  async files(hash: string): Promise<QbtTorrentFile[]> {
    if (this.filesDown) throw new Error('qbittorrent down');
    const release = this.releases.get(hash);
    if (!release || !this.torrents.has(hash)) return [];
    return this.relative(release).map((name) => ({ name, size: 4 * GB }));
  }

  async delete(hashes: string | string[], deleteFiles = false): Promise<void> {
    await this.beforeDelete();
    for (const hash of [hashes].flat()) {
      if (this.refuseDelete.has(hash)) throw new Error('refused');
      this.deletes.push({ hash, deleteFiles });
      const release = this.releases.get(hash);
      this.torrents.delete(hash);
      if (!deleteFiles || !release) continue;
      const targets = release.root ? [release.root] : release.files;
      for (const target of targets) {
        fs.rmSync(path.join(torrentsDir, target), {
          recursive: true,
          force: true,
        });
      }
    }
  }
}

function release(hash: string, root: string | null, files: string[]): void {
  qbt.releases.set(hash, { root, files });
}

function candidate(title: string, infoHash: string): IndexerCandidate {
  const parsed = parseRelease(title);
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
    release: parsed,
    score: score({ release: parsed, size: 4 * GB, seeders: 10 }, 'auto'),
  };
}

/** A movie whose chosen release is `hash`, ready for `startDownload`. */
function searching(hash: string, title: string): number {
  const item = library.create({ tmdbId: 603, title: 'Film', year: 1999 });
  library.update(item.id, {
    mediaState: 'searching',
    selectedTitle: title,
    selectedInfoHash: hash,
    selectedMagnetUrl: `magnet:?xt=urn:btih:${hash}`,
  });
  return item.id;
}

/** The running torrent gets to `fraction`, loses its peers and stalls. */
async function stallAt(hash: string, fraction: number): Promise<void> {
  Object.assign(qbt.torrents.get(hash) as Torrent, {
    progress: fraction,
    state: 'stalledDL',
  });
  await downloads.pollDownloads();
  clock += STALL_MS;
  await downloads.pollDownloads();
}

function cleanup() {
  return createTorrentCleanup({
    library,
    torrent: qbt,
    sessionHashes: () => downloads.sessionHashes(),
    libraryDir,
    savePath: SAVE_PATH,
    onWarning: (message) => warnings.push(message),
  });
}

async function orphans(): Promise<string[]> {
  return (await cleanup().preview()).orphans.map((o) => o.name).sort();
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-cleanup-dl-'));
  libraryDir = path.join(tmp, 'library');
  torrentsDir = path.join(libraryDir, 'torrents');
  fs.mkdirSync(torrentsDir, { recursive: true });
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  qbt = new FakeQbt();
  results = [];
  warnings = [];
  clock = 0;
  const indexer: Indexer = { search: async () => results };
  downloads = createDownloads({
    library,
    indexer,
    torrent: qbt,
    savePath: SAVE_PATH,
    downloadDir: torrentsDir,
    stallTimeoutMs: STALL_MS,
    now: () => clock,
    sleep: async () => {},
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const TITLE_A = 'The.Matrix.1999.1080p.WEB-DL.H.264-AAA';
const TITLE_B = 'The.Matrix.1999.1080p.WEB-DL.H.264-BBB';

describe('kept partial data (S2.3)', () => {
  it.each([0.4, 0.6])(
    'keeps the folder of every stalled release (the second at %s)',
    async (second) => {
      release('aaa', 'Folder.A', ['movie.mkv']);
      release('bbb', 'Folder.B', ['movie.mkv']);
      results = [candidate(TITLE_A, 'aaa'), candidate(TITLE_B, 'bbb')];
      const id = searching('aaa', TITLE_A);
      await downloads.startDownload(id);

      await stallAt('aaa', 0.6);
      await stallAt('bbb', second);

      expect(library.get(id)).toMatchObject({
        mediaState: 'stalled',
        selectedInfoHash: 'bbb',
      });
      expect(qbt.torrents.size).toBe(0);
      expect(await orphans()).toEqual([]);
      expect((await cleanup().preview()).unresolvedPartials).toEqual([]);
    },
  );

  it('keeps every file of a stalled torrent without a root folder', async () => {
    release('aaa', null, ['movie.mkv', 'movie.srt']);
    const id = searching('aaa', TITLE_A);
    await downloads.startDownload(id);

    await stallAt('aaa', 0.6);

    expect(library.get(id)?.mediaState).toBe('stalled');
    expect(await orphans()).toEqual([]);
  });

  it('keeps a folder whose name starts with dots', async () => {
    const folder = '...And.Justice.for.All.1979.x264-[YTS]';
    release('aaa', folder, ['movie.mkv']);
    const id = searching('aaa', 'And Justice For All (1979) [1080p]');
    await downloads.startDownload(id);

    await stallAt('aaa', 0.6);

    expect(await orphans()).toEqual([]);
  });

  it('warns, and keeps polling, when the files cannot be listed', async () => {
    release('aaa', null, ['movie.mkv', 'movie.srt']);
    const id = searching('aaa', TITLE_A);
    await downloads.startDownload(id);
    qbt.filesDown = true;

    await stallAt('aaa', 0.6);

    expect(library.get(id)?.mediaState).toBe('stalled');
    qbt.filesDown = false;
    expect((await cleanup().preview()).unresolvedPartials).toEqual(['Film']);
  });

  it('keeps the kept entries until the movie is ready', async () => {
    release('aaa', 'Folder.A', ['movie.mkv']);
    release('bbb', 'Folder.B', ['movie.mkv']);
    results = [candidate(TITLE_A, 'aaa'), candidate(TITLE_B, 'bbb')];
    const id = searching('aaa', TITLE_A);
    await downloads.startDownload(id);
    await stallAt('aaa', 0.6);
    Object.assign(qbt.torrents.get('bbb') as Torrent, {
      progress: 1,
      state: 'uploading',
    });

    await downloads.pollDownloads();

    expect(library.get(id)).toMatchObject({
      mediaState: 'importing',
      keptEntries: '["Folder.A"]',
    });
    expect(await orphans()).toEqual([]);

    library.update(id, { mediaState: 'ready' });
    expect(await orphans()).toEqual(['Folder.A']);
  });

  it('matches the selected title of an unfinished old row', async () => {
    write(`${TITLE_A}/movie.mkv`);
    searching('gone', TITLE_A);
    expect(await orphans()).toEqual([]);
  });

  it('deletes nothing when the stored entries are unreadable', async () => {
    write('Old/a');
    const id = searching('gone', TITLE_A);
    db.prepare('UPDATE items SET kept_entries = ? WHERE id = ?').run('{no', id);

    await expect(cleanup().clean(['Old'])).rejects.toThrow('unavailable');
    expect(onDisk('Old/a')).toBe(true);
  });

  it('keeps an importing item without a root folder', async () => {
    release('aaa', null, ['movie.mkv', 'movie.srt']);
    const id = searching('aaa', TITLE_A);
    await downloads.startDownload(id);
    Object.assign(qbt.torrents.get('aaa') as Torrent, {
      progress: 1,
      state: 'uploading',
    });
    await downloads.pollDownloads();

    expect(library.get(id)?.mediaState).toBe('importing');
    expect(await orphans()).toEqual([]);
  });
});

/** Run `start` the first time the cleanup stats something under `entry`. */
function whileMeasuring(entry: string, start: () => Promise<void>): void {
  const lstat = fs.promises.lstat.bind(fs.promises);
  let started = false;
  vi.spyOn(fs.promises, 'lstat').mockImplementation((async (
    target: fs.PathLike,
  ) => {
    if (!started && String(target).endsWith(entry)) {
      started = true;
      await start();
    }
    return lstat(target);
  }) as typeof fs.promises.lstat);
}

describe('a download that starts during a cleanup (S2.1)', () => {
  it('keeps its files when it starts while the entry is measured', async () => {
    release('aaa', 'Folder.A', ['movie.mkv']);
    write('Folder.A/movie.mkv');
    whileMeasuring('Folder.A', () =>
      downloads.startDownload(searching('aaa', TITLE_A)),
    );

    const result = await cleanup().clean(['Folder.A']);

    expect(result).toEqual({
      deleted: [],
      failed: ['Folder.A'],
      freedBytes: 0,
    });
    expect(onDisk('Folder.A/movie.mkv')).toBe(true);
  });

  it('keeps its files when it starts while a torrent is removed', async () => {
    release('old', 'Folder.A', ['movie.mkv']);
    release('aaa', 'Folder.A', ['movie.mkv']);
    await qbt.addTorrent({ infoHash: 'old' });
    qbt.beforeDelete = () =>
      downloads.startDownload(searching('aaa', TITLE_A));

    const result = await cleanup().clean(['Folder.A']);

    expect(result.failed).toEqual(['Folder.A']);
    expect(onDisk('Folder.A/movie.mkv')).toBe(true);
  });
});

describe('deleting (S5)', () => {
  it('keeps the files when a second torrent cannot be removed', async () => {
    release('one', 'Old', ['a.mkv']);
    release('two', 'Old', ['b.mkv']);
    await qbt.addTorrent({ infoHash: 'one' });
    await qbt.addTorrent({ infoHash: 'two' });
    qbt.refuseDelete.add('two');

    const result = await cleanup().clean(['Old']);

    expect(result).toEqual({ deleted: [], failed: ['Old'], freedBytes: 0 });
    expect(onDisk('Old/a.mkv') && onDisk('Old/b.mkv')).toBe(true);
    expect(qbt.deletes).toEqual([{ hash: 'one', deleteFiles: false }]);
  });

  it('deletes an orphan whose name starts with dots', async () => {
    write('...Leftover/a');
    const result = await cleanup().clean(['...Leftover']);
    expect(result.deleted).toEqual(['...Leftover']);
    expect(onDisk('...Leftover')).toBe(false);
  });

  it('gives the entry its name back when it cannot be deleted', async () => {
    write('Old/a');
    vi.spyOn(fs.promises, 'rm').mockRejectedValue(
      Object.assign(new Error(`busy ${tmp}`), { code: 'EBUSY' }),
    );

    const result = await cleanup().clean(['Old']);

    expect(result).toEqual({ deleted: [], failed: ['Old'], freedBytes: 0 });
    expect(fs.readdirSync(torrentsDir)).toEqual(['Old']);
    expect(warnings).toEqual(['cannot delete the orphan "Old": EBUSY']);
  });

  it('logs why a lookup failed, without paths', async () => {
    qbt.down = true;
    await expect(cleanup().preview()).rejects.toThrow('unavailable');
    expect(warnings).toEqual(['cleanup lookup failed: ECONNREFUSED']);
  });
});

describe('kept data through a clean and a retry (S2.3, S5)', () => {
  it('refuses the entries of stalled releases and the retry resumes them', async () => {
    release('aaa', 'Folder.A', ['movie.mkv']);
    release('bbb', 'Folder.B', ['movie.mkv']);
    results = [candidate(TITLE_A, 'aaa'), candidate(TITLE_B, 'bbb')];
    const id = searching('aaa', TITLE_A);
    await downloads.startDownload(id);
    await stallAt('aaa', 0.6);
    await stallAt('bbb', 0.4);
    fs.writeFileSync(path.join(torrentsDir, 'Folder.B/movie.mkv'), 'partial');

    const result = await cleanup().clean(['Folder.A', 'Folder.B']);
    expect(result.failed).toEqual(['Folder.A', 'Folder.B']);

    library.update(id, { mediaState: 'searching' });
    await downloads.startDownload(id, { automatic: true });
    expect([...qbt.torrents.keys()]).toEqual(['bbb']);
    expect(
      fs.readFileSync(path.join(torrentsDir, 'Folder.B/movie.mkv'), 'utf8'),
    ).toBe('partial');
  });

  it('lists a renamed leftover when its name was taken meanwhile', async () => {
    write('Old/a');
    vi.spyOn(fs.promises, 'rm').mockImplementationOnce(async () => {
      write('Old/new');
      throw Object.assign(new Error('io'), { code: 'EIO' });
    });
    expect((await cleanup().clean(['Old'])).failed).toEqual(['Old']);
    expect(onDisk('Old/new')).toBe(true);

    const [leftover] = await orphans();
    expect(leftover).toMatch(/^\.cleanup-/);
    expect((await cleanup().clean([leftover])).deleted).toEqual([leftover]);
    expect(fs.readdirSync(torrentsDir)).toEqual(['Old']);
  });
});
