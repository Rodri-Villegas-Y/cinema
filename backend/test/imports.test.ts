import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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
import { createImports, type Imports } from '../src/imports.js';
import { createEvents, type Events } from '../src/events.js';
import type { Jellyfin, JellyfinMovie } from '../src/jellyfin.js';

const TMDB_ID = 603;

class FakeJellyfin implements Jellyfin {
  refreshes = 0;
  lookups: { tmdbId: number; title: string }[] = [];
  /** Answer for lookups; `null` means "the item is not listed yet". */
  listed: JellyfinMovie | null = null;
  refreshError: unknown = null;

  async refreshLibrary(): Promise<void> {
    this.refreshes += 1;
    if (this.refreshError) throw this.refreshError;
  }

  async findMovieByTmdbId(
    tmdbId: number,
    title: string,
  ): Promise<JellyfinMovie | null> {
    this.lookups.push({ tmdbId, title });
    return this.listed;
  }
}

let tmp: string;
let db: Database.Database;
let library: LibraryStore;
let jellyfin: FakeJellyfin;
let warnings: string[];
let errors: unknown[];
let sleeps: number[];
let itemEvents: Events;
let imports: Imports;

function build(): void {
  jellyfin = new FakeJellyfin();
  warnings = [];
  errors = [];
  sleeps = [];
  itemEvents = createEvents({ db });
  imports = createImports({
    library,
    libraryDir: tmp,
    jellyfin,
    events: itemEvents,
    jellyfinTries: 3,
    jellyfinRetryMs: 10,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    onWarning: (message) => warnings.push(message),
    onError: (error) => errors.push(error),
  });
}

function importingItem(
  downloadPath: string,
  overrides: Partial<LibraryItem> = {},
  fields: { title?: string; year?: number } = {},
): LibraryItem {
  const created = library.create({
    tmdbId: TMDB_ID,
    title: fields.title ?? 'Hope',
    year: fields.year ?? 2026,
    qualityProfile: 'auto',
  });
  return library.update(created.id, {
    mediaState: 'importing',
    downloadPath,
    ...overrides,
  }) as LibraryItem;
}

/** Write `bytes` to `dir/name`, creating intermediate directories. */
function writeFile(dir: string, name: string, bytes: Buffer): string {
  const full = path.join(dir, name);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, bytes);
  return full;
}

/** A download directory with a small video, a big video and a text file. */
function movieDownload(): { dir: string; main: string } {
  const dir = path.join(tmp, 'torrents', 'Hope.2026.1080p.WEB-DL');
  const main = writeFile(dir, 'Hope.2026.1080p.mkv', Buffer.alloc(4096, 7));
  writeFile(dir, 'Sample/sample.mkv', Buffer.alloc(128, 1));
  writeFile(dir, 'info.txt', Buffer.from('not a video'));
  return { dir, main };
}

function expectedPath(): string {
  return path.join(
    tmp,
    'media',
    'movies',
    'Hope (2026) [tmdbid-603]',
    'Hope (2026).mkv',
  );
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-imports-'));
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  build();
});

afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('importDownload', () => {
  it('hardlinks the largest video and marks the item ready', async () => {
    const { main } = movieDownload();
    const item = importingItem(path.dirname(main));
    jellyfin.listed = { id: 'jf-1', name: 'Hope', tmdbId: String(TMDB_ID) };

    await imports.importDownload(item.id);

    const dest = expectedPath();
    expect(fs.existsSync(dest)).toBe(true);
    expect(fs.readFileSync(dest)).toEqual(fs.readFileSync(main));
    // Same inode: the file was linked, not copied.
    expect(fs.statSync(dest).ino).toBe(fs.statSync(main).ino);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('ready');
    // A fresh import queues the subtitle job; the worker picks it up (T10).
    expect(stored.subtitleState).toBe('pending');
    expect(stored.filePath).toBe(dest);
    expect(stored.mediaReadyAt).toEqual(expect.any(Number));
    expect(stored.error).toBeNull();

    expect(jellyfin.refreshes).toBe(1);
    expect(jellyfin.lookups).toEqual([{ tmdbId: TMDB_ID, title: 'Hope' }]);
    expect(warnings).toEqual([]);
  });

  it('fails with no-video when the download holds no video file', async () => {
    const dir = path.join(tmp, 'torrents', 'Hope.2026.1080p');
    writeFile(dir, 'info.txt', Buffer.from('not a video'));
    writeFile(dir, 'Hope.2026.1080p.rar', Buffer.alloc(2048, 0));
    const item = importingItem(dir);

    await imports.importDownload(item.id);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('failed');
    expect(stored.error).toBe('no-video');
    expect(stored.filePath).toBeNull();
    expect(jellyfin.refreshes).toBe(0);
  });

  it('falls back to a copy when the hardlink is cross-device', async () => {
    const { main } = movieDownload();
    const item = importingItem(path.dirname(main));
    const exdev = Object.assign(new Error('cross-device link'), {
      code: 'EXDEV',
    });
    jellyfin.listed = { id: 'jf-1', name: 'Hope', tmdbId: String(TMDB_ID) };
    const link = vi.spyOn(fs, 'linkSync').mockImplementationOnce(() => {
      throw exdev;
    });

    await imports.importDownload(item.id);

    expect(link).toHaveBeenCalledTimes(1);
    const dest = expectedPath();
    expect(fs.readFileSync(dest)).toEqual(fs.readFileSync(main));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('hardlink');

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('ready');
    expect(stored.filePath).toBe(dest);
  });

  it.each(['EPERM', 'ENOTSUP', 'EMLINK', 'EINVAL'])(
    'falls back to a copy when the hardlink fails with %s',
    async (code) => {
      // Windows host bind mounts reject links with EPERM/ENOTSUP/EMLINK/
      // EINVAL, not only EXDEV: the import must degrade, never fail.
      const { main } = movieDownload();
      const item = importingItem(path.dirname(main));
      jellyfin.listed = { id: 'jf-1', name: 'Hope', tmdbId: String(TMDB_ID) };
      const link = vi.spyOn(fs, 'linkSync').mockImplementationOnce(() => {
        throw Object.assign(new Error(`link failed: ${code}`), { code });
      });

      await imports.importDownload(item.id);

      expect(link).toHaveBeenCalledTimes(1);
      const dest = expectedPath();
      expect(fs.readFileSync(dest)).toEqual(fs.readFileSync(main));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('hardlink');
      expect((library.get(item.id) as LibraryItem).mediaState).toBe('ready');
      expect((library.get(item.id) as LibraryItem).filePath).toBe(dest);
    },
  );

  it('fails the import when the link error is not a known limitation', async () => {
    const { main } = movieDownload();
    const item = importingItem(path.dirname(main));
    vi.spyOn(fs, 'linkSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    });

    await imports.importDownload(item.id);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('failed');
    expect(stored.error).toBe('import_failed');
    expect(errors).toHaveLength(1);
  });

  it('writes media under LIBRARY_DIR, apart from the torrent tree', async () => {
    const { main } = movieDownload();
    const libraryDir = path.join(tmp, 'library');
    const split = createImports({
      library,
      libraryDir,
      jellyfin,
      jellyfinTries: 1,
      sleep: async () => {},
      onWarning: (message) => warnings.push(message),
    });
    const item = importingItem(path.dirname(main));

    await split.importDownload(item.id);

    const dest = (library.get(item.id) as LibraryItem).filePath as string;
    expect(dest.startsWith(path.join(libraryDir, 'media', 'movies'))).toBe(
      true,
    );
    expect(fs.existsSync(dest)).toBe(true);
  });

  it('gives the movie folder to the worker uid/gid when running as root (L23)', async () => {
    const { main } = movieDownload();
    const chowned: [string, number, number][] = [];
    const owned = createImports({
      library,
      libraryDir: tmp,
      jellyfin,
      jellyfinTries: 1,
      sleep: async () => {},
      owner: { uid: 1000, gid: 1000 },
      getuid: () => 0,
      chown: (target, uid, gid) => chowned.push([target, uid, gid]),
    });
    const item = importingItem(path.dirname(main));

    await owned.importDownload(item.id);

    const dest = (library.get(item.id) as LibraryItem).filePath as string;
    expect(chowned).toEqual([
      [path.join(tmp, 'media', 'movies'), 1000, 1000],
      [path.dirname(dest), 1000, 1000],
    ]);
  });

  it('leaves folder ownership alone when not running as root', async () => {
    const { main } = movieDownload();
    const chowned: unknown[] = [];
    const owned = createImports({
      library,
      libraryDir: tmp,
      jellyfin,
      jellyfinTries: 1,
      sleep: async () => {},
      owner: { uid: 1000, gid: 1000 },
      getuid: () => 1000,
      chown: () => chowned.push(1),
    });
    const item = importingItem(path.dirname(main));

    await owned.importDownload(item.id);

    expect(chowned).toHaveLength(0);
    expect(library.get(item.id)?.mediaState).toBe('ready');
  });

  it('strips filesystem-hostile characters from the target name', async () => {
    const dir = path.join(tmp, 'torrents', 'hostile');
    const source = writeFile(dir, 'feature.mkv', Buffer.alloc(1024, 3));
    const item = importingItem(
      path.dirname(source),
      {},
      { title: 'Hope: A/B? <C>' },
    );

    await imports.importDownload(item.id);

    const dest = path.join(
      tmp,
      'media',
      'movies',
      'Hope AB C (2026) [tmdbid-603]',
      'Hope AB C (2026).mkv',
    );
    expect(fs.existsSync(dest)).toBe(true);
    expect((library.get(item.id) as LibraryItem).filePath).toBe(dest);
  });

  it('ignores items that are not importing', async () => {
    const { main } = movieDownload();
    const item = importingItem(path.dirname(main), {
      mediaState: 'downloading',
    });

    await imports.importDownload(item.id);

    expect(fs.existsSync(expectedPath())).toBe(false);
    expect(library.get(item.id)?.mediaState).toBe('downloading');
  });

  it('keeps the item ready when Jellyfin is unreachable', async () => {
    const { main } = movieDownload();
    const item = importingItem(path.dirname(main));
    jellyfin.refreshError = new Error('connect ECONNREFUSED');

    await imports.importDownload(item.id);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('ready');
    expect(stored.filePath).toBe(expectedPath());
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('jellyfin');
  });

  it('gives up after bounded Jellyfin lookups and stays ready', async () => {
    const { main } = movieDownload();
    const item = importingItem(path.dirname(main));
    jellyfin.listed = null;

    await imports.importDownload(item.id);

    // 3 tries with a pause between them, then a warning — never a rollback.
    expect(jellyfin.lookups).toHaveLength(3);
    expect(sleeps).toEqual([10, 10]);
    expect((library.get(item.id) as LibraryItem).mediaState).toBe('ready');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('has not listed');
  });
});

describe('pollImports', () => {
  it('imports importing items, fails broken ones and leaves the rest', async () => {
    const { main } = movieDownload();
    const good = importingItem(path.dirname(main));
    const broken = importingItem(path.join(tmp, 'torrents', 'missing'));
    const untouched = importingItem(path.join(tmp, 'torrents', 'later'), {
      mediaState: 'downloading',
    });

    await expect(imports.pollImports()).resolves.toBeUndefined();

    expect((library.get(good.id) as LibraryItem).mediaState).toBe('ready');
    const failed = library.get(broken.id) as LibraryItem;
    expect(failed.mediaState).toBe('failed');
    expect(failed.error).toBe('import_failed');
    expect((library.get(untouched.id) as LibraryItem).mediaState).toBe(
      'downloading',
    );
    // One unexpected failure was reported, not thrown out of the poller.
    expect(errors).toHaveLength(1);
  });
});

describe('item events (T17)', () => {
  type Line = [string, string, string];

  function lines(itemId: number): Line[] {
    return itemEvents
      .list(itemId)
      .map((event) => [event.stage, event.level, event.message]);
  }

  it('records the import, the linked basename and the ready state', async () => {
    const { main } = movieDownload();
    const item = importingItem(path.dirname(main));
    jellyfin.listed = { id: 'jf-1', name: 'Hope', tmdbId: String(TMDB_ID) };

    await imports.importDownload(item.id);

    expect(lines(item.id)).toEqual([
      ['import', 'info', 'Importing'],
      ['import', 'info', 'Imported as Hope (2026).mkv (hardlink)'],
      ['import', 'info', 'Ready to play'],
    ]);
  });

  it('records a copy fallback as such', async () => {
    const { main } = movieDownload();
    const item = importingItem(path.dirname(main));
    vi.spyOn(fs, 'linkSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' });
    });

    await imports.importDownload(item.id);

    expect(lines(item.id)).toContainEqual([
      'import',
      'info',
      'Imported as Hope (2026).mkv (copy)',
    ]);
  });

  it('records a failed import with its code and no absolute path', async () => {
    const dir = path.join(tmp, 'torrents', 'Hope.2026.1080p');
    writeFile(dir, 'info.txt', Buffer.from('not a video'));
    const item = importingItem(dir);

    await imports.importDownload(item.id);

    expect(lines(item.id)).toEqual([
      ['import', 'info', 'Importing'],
      ['import', 'error', 'Import failed: no-video'],
    ]);
    for (const [, , message] of lines(item.id)) {
      expect(message).not.toContain(tmp);
      expect(message).not.toContain('/');
    }
  });

  it('records an unexpected link failure as an error', async () => {
    const { main } = movieDownload();
    const item = importingItem(path.dirname(main));
    vi.spyOn(fs, 'linkSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    });

    await imports.importDownload(item.id);

    expect(lines(item.id)).toContainEqual([
      'import',
      'error',
      'Import failed: import_failed',
    ]);
  });
});
