import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStorage, type StatfsInfo } from '../src/storage.js';
import { createSettings } from '../src/settings.js';
import { createDb, migrate } from '../src/db.js';
import Database from 'better-sqlite3';

let tmp: string;
let db: Database.Database;

function statfs(freeBlocks: number): (dir: string) => StatfsInfo {
  return () => ({ bsize: 1024, blocks: 1_000_000, bfree: freeBlocks });
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-storage-'));
  fs.mkdirSync(path.join(tmp, 'media', 'movies', 'Film (2026)'), {
    recursive: true,
  });
  fs.mkdirSync(path.join(tmp, 'torrents', 'some-torrent'), {
    recursive: true,
  });
  fs.writeFileSync(path.join(tmp, 'media', 'movies', 'Film (2026)', 'm.mp4'), 'x'.repeat(2048));
  fs.writeFileSync(path.join(tmp, 'torrents', 'some-torrent', 'm.mp4'), 'x'.repeat(1024));
  db = new Database(':memory:');
  migrate(db);
});

afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function storage(freeBlocks: number, minFreeGbDefault = 20) {
  return createStorage({
    libraryDir: tmp,
    settings: createSettings(db),
    minFreeGbDefault,
    statfs: statfs(freeBlocks),
  });
}

describe('diskUsage', () => {
  it('reads the volume and sums the media/torrents sizes', async () => {
    const usage = await storage(900_000).diskUsage();

    expect(usage.totalBytes).toBe(1024 * 1_000_000);
    expect(usage.freeBytes).toBe(1024 * 900_000);
    expect(usage.usedBytes).toBe(1024 * 100_000);
    expect(usage.mediaBytes).toBe(2048);
    expect(usage.torrentsBytes).toBe(1024);
  });

  it('treats a missing media/torrents directory as empty', async () => {
    fs.rmSync(path.join(tmp, 'media'), { recursive: true, force: true });
    fs.rmSync(path.join(tmp, 'torrents'), { recursive: true, force: true });

    const usage = await storage(900_000).diskUsage();
    expect(usage.mediaBytes).toBe(0);
    expect(usage.torrentsBytes).toBe(0);
  });
});

describe('minFreeGb', () => {
  it('uses the env default when nothing is stored', () => {
    expect(storage(0).minFreeGb()).toBe(20);
  });

  it('uses the stored setting over the default', () => {
    const settings = createSettings(db);
    settings.set('min_free_gb', '5');
    const store = createStorage({
      libraryDir: tmp,
      settings,
      minFreeGbDefault: 20,
      statfs: statfs(0),
    });
    expect(store.minFreeGb()).toBe(5);
  });

  it('falls back to the default on a malformed stored value', () => {
    const settings = createSettings(db);
    settings.set('min_free_gb', 'nonsense');
    const store = createStorage({
      libraryDir: tmp,
      settings,
      minFreeGbDefault: 20,
      statfs: statfs(0),
    });
    expect(store.minFreeGb()).toBe(20);
  });
});

describe('hasFreeSpace', () => {
  it('is true above the minimum and false below it', async () => {
    // 1024 * 900_000 blocks = 900 MiB free; 20 GiB minimum → below.
    expect(await storage(900_000).hasFreeSpace()).toBe(false);
    // 21 GiB free (21 * 1024^2 KiB) → above.
    const blocks = 21 * 1024 * 1024;
    expect(await storage(blocks).hasFreeSpace()).toBe(true);
  });
});

describe('invalidate', () => {
  it('drops the cached directory sizes', async () => {
    const store = storage(900_000);
    expect((await store.diskUsage()).torrentsBytes).toBe(1024);
    fs.rmSync(path.join(tmp, 'torrents'), { recursive: true, force: true });
    expect((await store.diskUsage()).torrentsBytes).toBe(1024);

    store.invalidate();
    expect((await store.diskUsage()).torrentsBytes).toBe(0);
  });
});
