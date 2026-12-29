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

  it('imports a single-file torrent whose path is the video itself', async () => {
    // qBittorrent's content_path is the file, not a folder, for these.
    const file = writeFile(
      path.join(tmp, 'torrents'),
      'Hope 1080.mkv',
      Buffer.alloc(4096, 7),
    );
    const item = importingItem(file);

    await imports.importDownload(item.id);

    expect(errors).toEqual([]);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'ready',
      filePath: expectedPath(),
      error: null,
    });
    expect(fs.readFileSync(expectedPath())).toEqual(Buffer.alloc(4096, 7));
    expect(fs.existsSync(file)).toBe(true);
  });

  it('fails a single-file download that is not a video', async () => {
    const file = writeFile(
      path.join(tmp, 'torrents'),
      'Hope.txt',
      Buffer.from('not a video'),
    );
    const item = importingItem(file);

    await imports.importDownload(item.id);

    expect(library.get(item.id)).toMatchObject({
      mediaState: 'failed',
      error: 'no-video',
    });
    expect(fs.existsSync(expectedPath())).toBe(false);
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

// --- S8: the upgrade swap --------------------------------------------------

interface TorrentDelete {
  hashes: string | string[];
  deleteFiles: boolean;
}

const torrentDeletes: TorrentDelete[] = [];

const fakeTorrent = {
  async delete(hashes: string | string[], deleteFiles = false) {
    torrentDeletes.push({ hashes, deleteFiles });
  },
};

/** A playable item whose video already sits in its movie folder (S8). */
function playedItem(
  mainName = 'Hope.2026.1080p.mkv',
  root = tmp,
): {
  item: LibraryItem;
  dir: string;
  video: string;
  subtitle: string;
  download: string;
  newMain: string;
} {
  const dir = path.join(root, 'media', 'movies', 'Hope (2026) [tmdbid-603]');
  const video = writeFile(dir, 'Hope (2026).mkv', Buffer.alloc(2048, 5));
  const subtitle = writeFile(dir, 'Hope (2026).es.srt', Buffer.from('subs'));
  const download = path.join(tmp, 'torrents', 'Hope.2026.1080p.WEB-DL');
  const newMain = writeFile(download, mainName, Buffer.alloc(4096, 7));

  const created = library.create({
    tmdbId: TMDB_ID,
    title: 'Hope',
    year: 2026,
    qualityProfile: 'auto',
  });
  const item = library.update(created.id, {
    mediaState: 'ready',
    subtitleState: 'ready',
    filePath: video,
    selectedInfoHash: 'old-hash',
    selectedTitle: 'Hope.2026.720p.WEB-DL.H.264-GRP',
    selectedQuality: '720p WEB-DL H.264',
    upgradeState: 'importing',
    upgradeInfoHash: 'new-hash',
    upgradeTitle: 'Hope.2026.1080p.WEB-DL.H.264-GRP',
    upgradeQuality: '1080p WEB-DL H.264',
    upgradeDownloadPath: download,
  }) as LibraryItem;
  library.insertTracks(item.id, [
    { language: 'es', path: subtitle, source: 'opensubtitles' },
  ]);
  return { item, dir, video, subtitle, download, newMain };
}

function upgradeImports(libraryDir = tmp): Imports {
  return createImports({
    library,
    libraryDir,
    jellyfin,
    events: itemEvents,
    torrent: fakeTorrent,
    jellyfinTries: 1,
    sleep: async () => {},
    onWarning: (message) => warnings.push(message),
    onError: (error) => errors.push(error),
  });
}

describe('importUpgrade (S8)', () => {
  beforeEach(() => {
    torrentDeletes.length = 0;
  });

  it('swaps the video in place, keeps the subtitles and drops the old torrent', async () => {
    const { item, video, subtitle, newMain } = playedItem();

    await upgradeImports().importUpgrade(item.id);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('ready');
    // Same folder, same name: the new file replaced the old one.
    expect(stored.filePath).toBe(video);
    expect(fs.readFileSync(video)).toEqual(fs.readFileSync(newMain));
    // The new release becomes the item's own quality.
    expect(stored.selectedInfoHash).toBe('new-hash');
    expect(stored.selectedTitle).toBe('Hope.2026.1080p.WEB-DL.H.264-GRP');
    expect(stored.selectedQuality).toBe('1080p WEB-DL H.264');
    expect(stored.upgradeState).toBeNull();
    expect(stored.upgradeInfoHash).toBeNull();
    expect(stored.upgradeDownloadPath).toBeNull();
    // The subtitle pipeline re-validates the kept tracks against the new
    // file: the tracks themselves are untouched.
    expect(stored.subtitleState).toBe('pending');
    expect(fs.existsSync(subtitle)).toBe(true);
    expect(library.listTracks(item.id)).toEqual([
      expect.objectContaining({ language: 'es', source: 'opensubtitles' }),
    ]);
    // The torrent of the old version is removed only after the swap.
    expect(torrentDeletes).toEqual([
      { hashes: 'old-hash', deleteFiles: true },
    ]);
    expect(jellyfin.refreshes).toBe(1);
  });

  it('removes the old file when the new one has another extension', async () => {
    const { item, dir, video, newMain } = playedItem('Hope.2026.1080p.mp4');

    await upgradeImports().importUpgrade(item.id);

    const stored = library.get(item.id) as LibraryItem;
    const dest = path.join(dir, 'Hope (2026).mp4');
    expect(stored.filePath).toBe(dest);
    expect(fs.readFileSync(dest)).toEqual(fs.readFileSync(newMain));
    expect(fs.existsSync(video)).toBe(false);
  });

  it('keeps the old video when the swap cannot be recorded', async () => {
    const { item, dir, video } = playedItem('Hope.2026.1080p.mp4');
    // A failing update must not leave the item pointing at a deleted file.
    vi.spyOn(library, 'update').mockImplementationOnce(() => {
      throw new Error('database is locked');
    });
    await upgradeImports().importUpgrade(item.id);
    expect(fs.readFileSync(video)).toEqual(Buffer.alloc(2048, 5));
    // No second video left behind, and the item keeps its own torrent.
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.mp4'))).toEqual([]);
    expect(library.get(item.id)).toMatchObject({
      filePath: video,
      selectedInfoHash: 'old-hash',
      upgradeState: null,
    });
    expect(torrentDeletes).toEqual([{ hashes: 'new-hash', deleteFiles: true }]);
  });

  it('drops the old file only after the new path is stored', async () => {
    const { item, dir, video } = playedItem('Hope.2026.1080p.mp4');
    const dest = path.join(dir, 'Hope (2026).mp4');
    let oldFileAtUpdate: boolean | null = null;
    const real = library.update;
    vi.spyOn(library, 'update').mockImplementation((id, patch) => {
      if (patch.filePath) oldFileAtUpdate = fs.existsSync(video);
      return real(id, patch);
    });
    await upgradeImports().importUpgrade(item.id);
    expect(oldFileAtUpdate).toBe(true);
    expect(fs.existsSync(video)).toBe(false);
    expect(library.get(item.id)?.filePath).toBe(dest);
  });

  it('keeps the old version playable when the new download has no video', async () => {
    const { item, video } = playedItem();
    const dir = path.join(tmp, 'torrents', 'Hope.2026.1080p.WEB-DL-broken');
    writeFile(dir, 'info.txt', Buffer.from('no video here'));
    const broken = library.update(item.id, {
      upgradeDownloadPath: dir,
    }) as LibraryItem;

    await upgradeImports().importUpgrade(broken.id);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('ready');
    expect(stored.filePath).toBe(video);
    expect(fs.existsSync(video)).toBe(true);
    expect(stored.selectedInfoHash).toBe('old-hash');
    expect(stored.upgradeState).toBeNull();
    // Only the useless new download is dropped; the old torrent is untouched.
    expect(torrentDeletes).toEqual([
      { hashes: 'new-hash', deleteFiles: true },
    ]);
    expect(jellyfin.refreshes).toBe(0);
  });

  it('keeps the old video when the swap cannot rename over it', async () => {
    const { item, dir, video } = playedItem();
    // A locked file (the TV is streaming it) is the realistic failure here.
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('file is locked'), { code: 'EPERM' });
    });

    await upgradeImports().importUpgrade(item.id);

    expect(fs.readFileSync(video)).toEqual(Buffer.alloc(2048, 5));
    // No half-done swap: no staging file left and no second video.
    expect(fs.readdirSync(dir).filter((name) => name.includes('upgrade'))).toEqual(
      [],
    );
    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('ready');
    expect(stored.filePath).toBe(video);
    expect(stored.selectedInfoHash).toBe('old-hash');
    expect(stored.upgradeState).toBeNull();
    expect(torrentDeletes.some((entry) => entry.hashes === 'old-hash')).toBe(
      false,
    );
  });

  it('refuses a video path outside the library and touches nothing', async () => {
    const { item, video, newMain } = playedItem();
    const outside = writeFile(
      path.join(tmp, 'outside'),
      'Hope (2026).mkv',
      Buffer.alloc(1024, 1),
    );
    library.update(item.id, { filePath: outside });

    await upgradeImports().importUpgrade(item.id);

    expect(fs.readFileSync(outside)).toEqual(Buffer.alloc(1024, 1));
    expect(fs.existsSync(video)).toBe(true);
    expect(fs.readFileSync(video)).not.toEqual(fs.readFileSync(newMain));
    expect(torrentDeletes.some((entry) => entry.hashes === 'old-hash')).toBe(
      false,
    );
    const stored = library.get(item.id) as LibraryItem;
    expect(stored.upgradeState).toBeNull();
    expect(stored.filePath).toBe(outside);
  });

  it('refuses a video that is not inside a movie folder', async () => {
    const { item, newMain } = playedItem();
    const loose = writeFile(
      path.join(tmp, 'media', 'movies'),
      'loose.mkv',
      Buffer.from('x'),
    );
    library.update(item.id, { filePath: loose });

    await upgradeImports().importUpgrade(item.id);

    expect(fs.readFileSync(loose)).toEqual(Buffer.from('x'));
    expect(fs.existsSync(newMain)).toBe(true);
    expect(torrentDeletes.some((entry) => entry.hashes === 'old-hash')).toBe(
      false,
    );
    expect((library.get(item.id) as LibraryItem).upgradeState).toBeNull();
  });

  it('swaps the video when LIBRARY_DIR is served through a link', async () => {
    // The reference deployment can mount the library through a symlink or a
    // junction: the stored path is lexical, the comparison must also accept
    // the real one.
    const real = path.join(tmp, 'real-library');
    fs.mkdirSync(path.join(real, 'media', 'movies'), { recursive: true });
    const link = path.join(tmp, 'library-link');
    fs.symlinkSync(real, link, 'junction');
    const { item, video, subtitle } = playedItem(undefined, link);

    await upgradeImports(link).importUpgrade(item.id);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored).toMatchObject({
      mediaState: 'ready',
      selectedInfoHash: 'new-hash',
      selectedQuality: '1080p WEB-DL H.264',
      subtitleState: 'pending',
      upgradeState: null,
      upgradeInfoHash: null,
    });
    expect(fs.readFileSync(video)).not.toEqual(Buffer.alloc(2048, 5));
    // The folder keeps the spelling of the configured root, so a later
    // upgrade of the same item passes the same guard.
    expect(stored.filePath).toBe(video);
    expect(fs.readFileSync(subtitle, 'utf8')).toBe('subs');
    expect(torrentDeletes).toEqual([
      { hashes: 'old-hash', deleteFiles: true },
    ]);
  });

  it('swaps a lower-resolution release the user chose and keeps the tracks', async () => {
    const { item, video, subtitle, newMain } = playedItem(
      'Hope.2026.720p.WEB-DL.H.264-GRP.mkv',
    );
    // T2: the user replaced the 1080p file with the 720p that carries the
    // original audio, so the new file is *worse* by resolution on purpose.
    library.update(item.id, {
      selectedTitle: 'Hope.2026.1080p.WEB-DL.H.264-GRP',
      selectedQuality: '1080p WEB-DL H.264',
      upgradeTitle: 'Hope.2026.720p.WEB-DL.H.264-GRP',
      upgradeQuality: '720p WEB-DL H.264',
    });

    await upgradeImports().importUpgrade(item.id);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored).toMatchObject({
      mediaState: 'ready',
      filePath: video,
      selectedInfoHash: 'new-hash',
      selectedTitle: 'Hope.2026.720p.WEB-DL.H.264-GRP',
      selectedQuality: '720p WEB-DL H.264',
      subtitleState: 'pending',
      upgradeState: null,
    });
    expect(fs.readFileSync(video)).toEqual(fs.readFileSync(newMain));
    // The subtitle tracks survive the swap and are re-synced by the pipeline.
    expect(fs.readFileSync(subtitle, 'utf8')).toBe('subs');
    expect(library.listTracks(item.id)).toEqual([
      expect.objectContaining({ language: 'es', source: 'opensubtitles' }),
    ]);
    expect(torrentDeletes).toEqual([
      { hashes: 'old-hash', deleteFiles: true },
    ]);
  });

  it('ignores an item without an upgrade to import', async () => {
    const { item, video } = playedItem();
    library.update(item.id, { upgradeState: null });

    await upgradeImports().importUpgrade(item.id);

    expect(library.get(item.id)?.filePath).toBe(video);
    expect(torrentDeletes).toEqual([]);
  });

  it('imports upgrade items from the poller, not the media ones', async () => {
    const { item } = playedItem();

    await upgradeImports().pollImports();

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.upgradeState).toBeNull();
    expect(stored.selectedInfoHash).toBe('new-hash');
  });

  it('never logs an absolute path', async () => {
    const { item } = playedItem();

    await upgradeImports().importUpgrade(item.id);

    const messages = itemEvents.list(item.id).map((event) => event.message);
    expect(messages.length).toBeGreaterThan(0);
    for (const message of messages) expect(message).not.toContain(tmp);
  });
});

// A finished torrent without a root folder: `downloadPath` is `torrents/`
// itself, shared with every other download.
describe('a download without a root folder', () => {
  let names: string[] | Error;

  const withFiles = () =>
    createImports({
      library,
      libraryDir: tmp,
      events: itemEvents,
      torrent: {
        files: async () => {
          if (names instanceof Error) throw names;
          return names.map((name) => ({ name, size: 1 }));
        },
        delete: async () => {
          throw new Error('must not delete');
        },
      } as unknown as TorrentClient,
      onError: (error) => errors.push(error),
      onWarning: (message) => warnings.push(message),
    });

  /** Its own small video beside a bigger partial of another release. */
  function shared(): { root: string; own: string } {
    const root = path.join(tmp, 'torrents');
    const own = writeFile(root, 'mine.mkv', Buffer.alloc(64, 1));
    writeFile(root, 'mine.srt', Buffer.from('subs'));
    writeFile(root, 'Other.Release/other.mkv', Buffer.alloc(4096, 2));
    names = ['mine.mkv', 'mine.srt'];
    return { root, own };
  }

  it('imports only the files of its own torrent', async () => {
    const { root, own } = shared();
    const item = importingItem(root, { selectedInfoHash: 'aaa' });

    await withFiles().importDownload(item.id);

    expect(library.get(item.id)).toMatchObject({
      mediaState: 'ready',
      filePath: expectedPath(),
    });
    expect(fs.readFileSync(expectedPath())).toEqual(fs.readFileSync(own));
  });

  it.each([
    ['qBittorrent fails', new Error('down')],
    ['the torrent is gone', [] as string[]],
    ['a name points outside', ['../media/x.mkv']],
  ])('fails instead of guessing when %s', async (_name, answer) => {
    const { root } = shared();
    names = answer;
    const item = importingItem(root, { selectedInfoHash: 'aaa' });

    await withFiles().importDownload(item.id);

    expect(library.get(item.id)).toMatchObject({
      mediaState: 'failed',
      error: 'files_unknown',
      filePath: null,
    });
    expect(fs.existsSync(path.join(tmp, 'media'))).toBe(false);
    expect(itemEvents.list(item.id).map((e) => e.message)).toContain(
      'Import failed: files_unknown',
    );
  });

  it('does the same for a better version, keeping its download', async () => {
    const { item, video } = playedItem();
    const { root } = shared();
    names = new Error('down');
    library.update(item.id, { upgradeDownloadPath: root });

    await withFiles().importUpgrade(item.id);

    expect(library.get(item.id)).toMatchObject({
      mediaState: 'ready',
      filePath: video,
      upgradeState: null,
    });
    expect(fs.readFileSync(video)).toEqual(Buffer.alloc(2048, 5));
    expect(itemEvents.list(item.id).map((e) => e.message)).toContain(
      'Upgrade failed: files_unknown',
    );
  });

  it('upgrades with the files of the new torrent only', async () => {
    const { item, video } = playedItem();
    const { root, own } = shared();
    library.update(item.id, { upgradeDownloadPath: root });

    await createImports({
      library,
      libraryDir: tmp,
      torrent: {
        files: async () => [{ name: 'mine.mkv', size: 1 }],
        delete: async () => {},
      } as unknown as TorrentClient,
    }).importUpgrade(item.id);

    expect(library.get(item.id)?.selectedInfoHash).toBe('new-hash');
    expect(fs.readFileSync(video)).toEqual(fs.readFileSync(own));
  });
});
