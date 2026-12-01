import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import {
  createLibrary,
  type LibraryItem,
  type LibraryStore,
} from '../src/library.js';
import {
  createRetention,
  type PurgeEvent,
  type Retention,
  type RetentionMode,
  type RetentionReport,
} from '../src/retention.js';
import type {
  AddTorrentInput,
  QbtTorrentFile,
  QbtTorrentInfo,
  TorrentClient,
} from '../src/torrent.js';

const GB = 1024 ** 3;

/** Torrent client whose per-hash failure is scriptable. */
class FakeTorrent implements TorrentClient {
  readonly infos = new Map<string, QbtTorrentInfo>();
  readonly deleted: { hashes: string[]; deleteFiles: boolean }[] = [];
  readonly infoCalls: (string | string[] | undefined)[] = [];
  /** Hashes whose `delete` call throws (T15a safety rule e). */
  readonly failingDeletes = new Set<string>();
  /** When set, `info` throws as an unreachable qBittorrent would. */
  infoError: unknown = null;
  logins = 0;

  async login(): Promise<void> {
    this.logins += 1;
  }

  async addTorrent(_input: AddTorrentInput): Promise<string> {
    return 'added-hash';
  }

  async info(hashes?: string | string[]): Promise<QbtTorrentInfo[]> {
    this.infoCalls.push(hashes);
    if (this.infoError) throw this.infoError;
    const list =
      hashes === undefined
        ? [...this.infos.keys()]
        : Array.isArray(hashes)
          ? hashes
          : [hashes];
    return list
      .map((hash) => this.infos.get(hash))
      .filter((info): info is QbtTorrentInfo => Boolean(info));
  }

  async files(_hash: string): Promise<QbtTorrentFile[]> {
    return [];
  }

  async start(_hashes: string | string[]): Promise<void> {}

  async stop(_hashes: string | string[]): Promise<void> {}
  async forceStart(_hashes: string | string[], _value?: boolean): Promise<void> {}

  async delete(hashes: string | string[], deleteFiles = false): Promise<void> {
    const list = Array.isArray(hashes) ? hashes : [hashes];
    for (const hash of list) {
      if (this.failingDeletes.has(hash)) {
        throw new Error(`delete failed for ${hash}`);
      }
    }
    this.deleted.push({ hashes: list, deleteFiles });
    for (const hash of list) this.infos.delete(hash);
  }
}

let tmp: string;
let downloadDir: string;
let mediaRoot: string;
let db: Database.Database;
let library: LibraryStore;
let torrent: FakeTorrent;
let purges: PurgeEvent[];
let warnings: string[];
let clock: number;

function build(overrides: {
  mode?: RetentionMode;
  seedRatio?: number;
  maxHours?: number;
  dryRun?: boolean;
  statFile?: (target: string) => { isFile: boolean; size: number } | null;
}): Retention {
  return createRetention({
    library,
    torrent,
    mode: overrides.mode ?? 'ratio',
    seedRatio: overrides.seedRatio ?? 1,
    maxHours: overrides.maxHours ?? 48,
    dryRun: overrides.dryRun ?? false,
    now: () => clock,
    ...(overrides.statFile ? { statFile: overrides.statFile } : {}),
    onPurge: (event) => purges.push(event),
    onWarning: (message) => warnings.push(message),
  });
}

/** A ready item with the media file and torrent the sweep needs. */
function readyItem(options: {
  hash?: string;
  title?: string;
  filePath?: string;
  downloadPath?: string | null;
}): LibraryItem {
  const created = library.create({
    tmdbId: 78,
    title: options.title ?? 'Blade Runner',
    year: 1982,
    qualityProfile: 'auto',
  });
  return library.update(created.id, {
    mediaState: 'ready',
    selectedInfoHash: options.hash ?? 'aaa',
    selectedTitle: 'Blade.Runner.1982.1080p.WEB-DL',
    downloadPath: options.downloadPath ?? path.join(downloadDir, 'release'),
    filePath: options.filePath ?? mediaFile(options.title ?? 'Blade Runner'),
  }) as LibraryItem;
}

function torrentInfo(
  hash: string,
  overrides: Partial<QbtTorrentInfo> = {},
): QbtTorrentInfo {
  return {
    hash,
    name: `release-${hash}`,
    state: 'uploading',
    progress: 1,
    size: 4 * GB,
    save_path: downloadDir,
    content_path: path.join(downloadDir, hash),
    category: 'movies',
    ratio: 1,
    seeding_time: 0,
    ...overrides,
  };
}

/** Write a small file under `media/movies/<title>/<title>.mp4`. */
function mediaFile(title: string): string {
  const dir = path.join(mediaRoot, title);
  fs.mkdirSync(dir, { recursive: true });
  const full = path.join(dir, `${title}.mp4`);
  fs.writeFileSync(full, Buffer.alloc(4096, 3));
  return full;
}

function reasons(report: RetentionReport): string[] {
  return report.skipped.map((entry) => entry.reason);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-retention-'));
  downloadDir = path.join(tmp, 'torrents');
  mediaRoot = path.join(tmp, 'media', 'movies');
  fs.mkdirSync(downloadDir, { recursive: true });
  fs.mkdirSync(mediaRoot, { recursive: true });
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  torrent = new FakeTorrent();
  purges = [];
  warnings = [];
  clock = 1_700_000_000_000;
});

afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('retention modes', () => {
  it('keep does nothing at all, not even an API call', async () => {
    readyItem({ hash: 'aaa' });
    torrent.infos.set(
      'aaa',
      torrentInfo('aaa', { ratio: 9, seeding_time: 1e6 }),
    );

    const report = await build({ mode: 'keep' }).sweep();

    expect(report).toEqual({ purged: [], skipped: [], dryRun: false });
    expect(torrent.infoCalls).toEqual([]);
    expect(torrent.deleted).toEqual([]);
    expect(purges).toEqual([]);
  });

  it('remove purges a finished torrent as soon as the item is ready', async () => {
    const item = readyItem({ hash: 'aaa', title: 'Blade Runner' });
    const file = item.filePath as string;
    torrent.infos.set(
      'aaa',
      torrentInfo('aaa', { ratio: 0, seeding_time: 60 }),
    );

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.purged).toHaveLength(1);
    expect(report.purged[0]).toMatchObject({
      itemId: item.id,
      title: 'Blade Runner',
    });
    expect(report.skipped).toEqual([]);
    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: true }]);
    expect(purges).toHaveLength(1);
    expect(purges[0]).toMatchObject({
      itemId: item.id,
      title: 'Blade Runner',
      infoHash: 'aaa',
      ratio: 0,
      seedingHours: 1 / 60,
      mode: 'remove',
      dryRun: false,
    });
    // The media file is untouched: only the torrent name goes away.
    expect(fs.existsSync(file)).toBe(true);
    expect(warnings).toEqual([]);
  });

  it('ratio purges once the seed ratio is reached', async () => {
    readyItem({ hash: 'aaa' });
    torrent.infos.set(
      'aaa',
      torrentInfo('aaa', { ratio: 1, seeding_time: 600 }),
    );

    const report = await build({ mode: 'ratio', seedRatio: 1 }).sweep();

    expect(report.purged).toHaveLength(1);
    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: true }]);
  });

  it('ratio honours a lower configured seed ratio', async () => {
    readyItem({ hash: 'aaa' });
    torrent.infos.set(
      'aaa',
      torrentInfo('aaa', { ratio: 0.5, seeding_time: 0 }),
    );

    const below = await build({ mode: 'ratio', seedRatio: 0.75 }).sweep();
    expect(below.purged).toEqual([]);
    expect(reasons(below)).toEqual(['seeding-threshold-not-reached']);
    expect(torrent.deleted).toEqual([]);

    const reached = await build({ mode: 'ratio', seedRatio: 0.5 }).sweep();
    expect(reached.purged).toHaveLength(1);
    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: true }]);
  });

  it('ratio purges at the time cap even when the swarm never gave back', async () => {
    // A torrent with no leechers never reaches the ratio: the time cap is the
    // only thing that stops it from seeding forever.
    readyItem({ hash: 'aaa' });
    torrent.infos.set(
      'aaa',
      torrentInfo('aaa', { ratio: 0, seeding_time: 48 * 3600 }),
    );

    const report = await build({
      mode: 'ratio',
      seedRatio: 1,
      maxHours: 48,
    }).sweep();

    expect(report.purged).toHaveLength(1);
  });

  it('ratio keeps seeding below both thresholds', async () => {
    readyItem({ hash: 'aaa' });
    torrent.infos.set(
      'aaa',
      torrentInfo('aaa', { ratio: 0.5, seeding_time: 47 * 3600 }),
    );

    const report = await build({
      mode: 'ratio',
      seedRatio: 1,
      maxHours: 48,
    }).sweep();

    expect(report.purged).toEqual([]);
    expect(report.skipped).toEqual([
      { itemId: 1, reason: 'seeding-threshold-not-reached' },
    ]);
    expect(torrent.deleted).toEqual([]);
    // Not an anomaly: no warning, no purge log line.
    expect(warnings).toEqual([]);
    expect(purges).toEqual([]);
  });

  it('ratio with maxHours 0 has no time cap', async () => {
    readyItem({ hash: 'aaa' });
    torrent.infos.set(
      'aaa',
      torrentInfo('aaa', { ratio: 0, seeding_time: 10_000 * 3600 }),
    );

    const report = await build({
      mode: 'ratio',
      seedRatio: 1,
      maxHours: 0,
    }).sweep();

    expect(report.purged).toEqual([]);
    expect(reasons(report)).toEqual(['seeding-threshold-not-reached']);
    expect(torrent.deleted).toEqual([]);
  });
});

describe('retention safety rules', () => {
  it('never purges a torrent that is not 100 % finished', async () => {
    readyItem({ hash: 'aaa' });
    torrent.infos.set(
      'aaa',
      torrentInfo('aaa', { progress: 0.98, ratio: 5, seeding_time: 1e6 }),
    );

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.purged).toEqual([]);
    expect(report.skipped).toEqual([{ itemId: 1, reason: 'not-finished' }]);
    expect(torrent.deleted).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('not-finished');
  });

  it('never purges when the media file is missing', async () => {
    readyItem({ hash: 'aaa' });
    torrent.infos.set('aaa', torrentInfo('aaa'));

    const report = await build({
      mode: 'remove',
      statFile: () => null,
    }).sweep();

    expect(report.purged).toEqual([]);
    expect(report.skipped).toEqual([{ itemId: 1, reason: 'media-missing' }]);
    expect(torrent.deleted).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('media-missing');
  });

  it('never purges when the media path is not a regular file', async () => {
    const dir = path.join(mediaRoot, 'Blade Runner');
    fs.mkdirSync(dir, { recursive: true });
    readyItem({ hash: 'aaa', filePath: dir });
    torrent.infos.set('aaa', torrentInfo('aaa'));

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.skipped).toEqual([
      { itemId: 1, reason: 'media-not-regular' },
    ]);
    expect(torrent.deleted).toEqual([]);
  });

  it('never purges an empty media file', async () => {
    const file = mediaFile('Blade Runner');
    fs.writeFileSync(file, '');
    readyItem({ hash: 'aaa', filePath: file });
    torrent.infos.set('aaa', torrentInfo('aaa'));

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.skipped).toEqual([{ itemId: 1, reason: 'media-empty' }]);
    expect(torrent.deleted).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  it('never purges when the media path is inside the download path', async () => {
    // A misconfiguration that would delete the only copy of the film.
    const releaseDir = path.join(downloadDir, 'Blade.Runner.1982.1080p');
    fs.mkdirSync(releaseDir, { recursive: true });
    const file = path.join(releaseDir, 'Blade Runner.mp4');
    fs.writeFileSync(file, Buffer.alloc(1024, 1));
    readyItem({ hash: 'aaa', filePath: file, downloadPath: releaseDir });
    torrent.infos.set('aaa', torrentInfo('aaa'));

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.purged).toEqual([]);
    expect(report.skipped).toEqual([
      { itemId: 1, reason: 'media-inside-download' },
    ]);
    expect(torrent.deleted).toEqual([]);
    expect(fs.existsSync(file)).toBe(true);
  });

  it('never purges when the media path equals the download path', async () => {
    // A single-file torrent: qBittorrent reports content_path = the file.
    const releaseDir = path.join(downloadDir, 'Blade.Runner.1982.1080p');
    fs.mkdirSync(releaseDir, { recursive: true });
    const file = path.join(releaseDir, 'Blade Runner.mp4');
    fs.writeFileSync(file, Buffer.alloc(1024, 1));
    readyItem({ hash: 'aaa', filePath: file, downloadPath: file });
    torrent.infos.set('aaa', torrentInfo('aaa'));

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.skipped).toEqual([
      { itemId: 1, reason: 'media-inside-download' },
    ]);
    expect(torrent.deleted).toEqual([]);
  });

  it('one failing item never aborts the sweep', async () => {
    const unfinished = readyItem({ hash: 'aaa', title: 'Unfinished' });
    const broken = readyItem({ hash: 'bbb', title: 'Broken' });
    const good = readyItem({ hash: 'ccc', title: 'Good' });
    torrent.infos.set('aaa', torrentInfo('aaa', { progress: 0.5 }));
    torrent.infos.set('bbb', torrentInfo('bbb'));
    torrent.infos.set('ccc', torrentInfo('ccc'));
    // Break the media of the middle item after the file was created.
    fs.rmSync(broken.filePath as string);
    fs.mkdirSync(broken.filePath as string);

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.purged.map((entry) => entry.itemId)).toEqual([good.id]);
    expect(report.skipped).toEqual([
      { itemId: unfinished.id, reason: 'not-finished' },
      { itemId: broken.id, reason: 'media-not-regular' },
    ]);
    expect(torrent.deleted).toEqual([{ hashes: ['ccc'], deleteFiles: true }]);
  });
});

describe('retention dry run', () => {
  it('performs every check, logs the purge and deletes nothing', async () => {
    const item = readyItem({ hash: 'aaa', title: 'Blade Runner' });
    const unfinished = readyItem({ hash: 'bbb', title: 'Unfinished' });
    torrent.infos.set(
      'aaa',
      torrentInfo('aaa', { ratio: 2, seeding_time: 7200 }),
    );
    torrent.infos.set('bbb', torrentInfo('bbb', { progress: 0.5 }));

    const report = await build({ mode: 'remove', dryRun: true }).sweep();

    expect(report.dryRun).toBe(true);
    expect(report.purged).toEqual([]);
    expect(report.skipped).toEqual([
      { itemId: item.id, reason: 'dry-run' },
      // Safety checks still run: an unfinished torrent is reported as such.
      { itemId: unfinished.id, reason: 'not-finished' },
    ]);
    expect(torrent.deleted).toEqual([]);
    expect(purges).toHaveLength(1);
    expect(purges[0]).toMatchObject({
      itemId: item.id,
      infoHash: 'aaa',
      ratio: 2,
      seedingHours: 2,
      dryRun: true,
    });
    expect(fs.existsSync(item.filePath as string)).toBe(true);
  });
});

describe('retention resilience', () => {
  it('reports a delete failure and keeps going', async () => {
    const failing = readyItem({ hash: 'aaa', title: 'Failing' });
    const good = readyItem({ hash: 'bbb', title: 'Good' });
    torrent.infos.set('aaa', torrentInfo('aaa'));
    torrent.infos.set('bbb', torrentInfo('bbb'));
    torrent.failingDeletes.add('aaa');

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.purged.map((entry) => entry.itemId)).toEqual([good.id]);
    expect(report.skipped).toEqual([
      { itemId: failing.id, reason: 'delete-failed' },
    ]);
    expect(torrent.deleted).toEqual([{ hashes: ['bbb'], deleteFiles: true }]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('delete-failed');
  });

  it('is idempotent: the second sweep finds the torrent gone', async () => {
    readyItem({ hash: 'aaa' });
    torrent.infos.set('aaa', torrentInfo('aaa'));
    const retention = build({ mode: 'remove' });

    const first = await retention.sweep();
    const second = await retention.sweep();

    expect(first.purged).toHaveLength(1);
    expect(torrent.deleted).toHaveLength(1);
    expect(second.purged).toEqual([]);
    expect(second.skipped).toEqual([{ itemId: 1, reason: 'torrent-gone' }]);
    expect(torrent.deleted).toHaveLength(1);
  });

  it('treats a hardlinked and a copied media file alike', async () => {
    // The import hardlinks when it can and copies when it cannot: purging the
    // torrent is correct in both cases, because the media name keeps the data.
    const source = path.join(downloadDir, 'Blade.Runner.1982.1080p.mp4');
    fs.writeFileSync(source, Buffer.alloc(2048, 5));
    const linked = mediaFile('Blade Runner');
    fs.rmSync(linked);
    fs.linkSync(source, linked);

    const copySource = path.join(downloadDir, 'Hope.2026.1080p.mp4');
    fs.writeFileSync(copySource, Buffer.alloc(2048, 6));
    const copied = mediaFile('Hope');
    fs.copyFileSync(copySource, copied);

    readyItem({ hash: 'aaa', title: 'Blade Runner', filePath: linked });
    readyItem({ hash: 'bbb', title: 'Hope', filePath: copied });
    torrent.infos.set('aaa', torrentInfo('aaa'));
    torrent.infos.set('bbb', torrentInfo('bbb'));

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.purged).toHaveLength(2);
    expect(torrent.deleted).toHaveLength(2);

    // What qBittorrent does with deleteFiles=true: remove the torrent's name.
    fs.rmSync(source);
    fs.rmSync(copySource);
    expect(fs.readFileSync(linked)).toHaveLength(2048);
    expect(fs.readFileSync(copied)).toHaveLength(2048);
  });

  it('asks qBittorrent once for every candidate hash', async () => {
    readyItem({ hash: 'aaa', title: 'One' });
    readyItem({ hash: 'bbb', title: 'Two' });
    readyItem({ hash: 'ccc', title: 'Three' });
    for (const hash of ['aaa', 'bbb', 'ccc']) {
      torrent.infos.set(hash, torrentInfo(hash));
    }

    const report = await build({ mode: 'remove' }).sweep();

    expect(torrent.infoCalls).toEqual([['aaa', 'bbb', 'ccc']]);
    expect(report.purged).toHaveLength(3);
    expect(torrent.deleted).toHaveLength(3);
  });

  it('ignores items that are not ready or lack a torrent or a file', async () => {
    torrent.infos.set('aaa', torrentInfo('aaa'));
    readyItem({ hash: 'aaa' });
    const requested = library.create({
      tmdbId: 603,
      title: 'The Matrix',
      year: 1999,
    });
    library.update(requested.id, {
      selectedInfoHash: 'zzz',
      filePath: mediaFile('The Matrix'),
    });
    const noHash = library.create({
      tmdbId: 604,
      title: 'Hope',
      year: 2026,
    });
    library.update(noHash.id, {
      mediaState: 'ready',
      filePath: mediaFile('Hope'),
    });
    const noFile = library.create({
      tmdbId: 605,
      title: 'Street Fighter',
      year: 2026,
    });
    library.update(noFile.id, {
      mediaState: 'ready',
      selectedInfoHash: 'yyy',
    });

    const report = await build({ mode: 'remove' }).sweep();

    expect(torrent.infoCalls).toEqual([['aaa']]);
    expect(report.purged).toHaveLength(1);
    expect(report.skipped).toEqual([]);
  });

  it('skips every candidate when qBittorrent is unreachable', async () => {
    readyItem({ hash: 'aaa', title: 'One' });
    readyItem({ hash: 'bbb', title: 'Two' });
    torrent.infoError = new Error('connection refused');

    const report = await build({ mode: 'remove' }).sweep();

    expect(report.purged).toEqual([]);
    expect(report.skipped).toEqual([
      { itemId: 1, reason: 'torrent-unavailable' },
      { itemId: 2, reason: 'torrent-unavailable' },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('connection refused');
  });
});
