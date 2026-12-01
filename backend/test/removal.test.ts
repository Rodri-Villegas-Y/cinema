import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import { createLibrary } from '../src/library.js';
import { createRemoval } from '../src/removal.js';

let tmp: string;
let libraryDir: string;
let db: Database.Database;

interface FakeTorrent {
  deletes: { hashes: string | string[]; deleteFiles: boolean }[];
  fail: boolean;
}

function makeTorrent(): FakeTorrent {
  return { deletes: [], fail: false };
}

const torrentClient = {
  async delete(hashes: string | string[], deleteFiles = false) {
    fake.deletes.push({ hashes, deleteFiles });
    if (fake.fail) throw new Error('qbittorrent down');
  },
};

let fake: FakeTorrent;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-removal-'));
  libraryDir = path.join(tmp, 'library');
  fs.mkdirSync(path.join(libraryDir, 'media', 'movies', 'Film (2026)'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(libraryDir, 'media', 'movies', 'Film (2026)', 'Film (2026).mp4'),
    'video',
  );
  db = new Database(':memory:');
  migrate(db);
  fake = makeTorrent();
});

afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function item() {
  const library = createLibrary(db);
  const created = library.create({ tmdbId: 603, title: 'Film', year: 2026 });
  return library.update(created.id, {
    mediaState: 'ready',
    filePath: path.join(
      libraryDir,
      'media',
      'movies',
      'Film (2026)',
      'Film (2026).mp4',
    ),
    selectedInfoHash: 'deadbeef',
  })!;
}

describe('remove', () => {
  it('deletes the movie folder, the torrent and the row', async () => {
    const library = createLibrary(db);
    const created = item();
    const removal = createRemoval({
      library,
      torrent: torrentClient,
      libraryDir,
    });

    await removal.remove(created.id);

    expect(
      fs.existsSync(path.join(libraryDir, 'media', 'movies', 'Film (2026)')),
    ).toBe(false);
    expect(fake.deletes).toEqual([{ hashes: 'deadbeef', deleteFiles: true }]);
    expect(library.get(created.id)).toBeNull();
  });

  it('keeps the row and media when the torrent cannot be deleted', async () => {
    const library = createLibrary(db);
    const created = item();
    fake.fail = true;
    const warnings: string[] = [];
    const removal = createRemoval({
      library,
      torrent: torrentClient,
      libraryDir,
      onWarning: (message) => warnings.push(message),
    });

    await expect(removal.remove(created.id)).rejects.toMatchObject({
      status: 502,
    });
    // The torrent is deleted first, so its failure leaves the media and the
    // row untouched: the row still references the torrent for a retry.
    expect(library.get(created.id)).not.toBeNull();
    expect(
      fs.existsSync(path.join(libraryDir, 'media', 'movies', 'Film (2026)')),
    ).toBe(true);
    expect(warnings.length).toBe(1);
  });

  it('deletes the torrent and row when there is no media file yet', async () => {
    const library = createLibrary(db);
    const created = library.update(
      library.create({ tmdbId: 603, title: 'Film', year: 2026 }).id,
      { mediaState: 'downloading', filePath: null, selectedInfoHash: 'hash1' },
    )!;
    const removal = createRemoval({
      library,
      torrent: torrentClient,
      libraryDir,
    });

    await removal.remove(created.id);

    expect(library.get(created.id)).toBeNull();
    expect(fake.deletes).toEqual([{ hashes: 'hash1', deleteFiles: true }]);
  });

  it('rejects an unknown item', async () => {
    const removal = createRemoval({
      library: createLibrary(db),
      torrent: torrentClient,
      libraryDir,
    });
    await expect(removal.remove(999)).rejects.toMatchObject({ status: 404 });
  });

  it('rejects a media path outside the library without touching the torrent', async () => {
    const library = createLibrary(db);
    const created = library.update(
      library.create({ tmdbId: 603, title: 'Film', year: 2026 }).id,
      { mediaState: 'ready', filePath: '/tmp/elsewhere.mp4', selectedInfoHash: 'h' },
    )!;
    const removal = createRemoval({
      library,
      torrent: torrentClient,
      libraryDir,
    });

    await expect(removal.remove(created.id)).rejects.toMatchObject({
      status: 400,
    });
    // The path is validated before any mutation: the torrent is untouched.
    expect(fake.deletes).toEqual([]);
    expect(library.get(created.id)).not.toBeNull();
  });

  it('rejects a media file not under media/movies', async () => {
    const library = createLibrary(db);
    const loose = path.join(libraryDir, 'loose.mp4');
    fs.writeFileSync(loose, 'x');
    const created = library.update(
      library.create({ tmdbId: 603, title: 'Film', year: 2026 }).id,
      { mediaState: 'ready', filePath: loose, selectedInfoHash: 'h' },
    )!;
    const removal = createRemoval({
      library,
      torrent: torrentClient,
      libraryDir,
    });

    await expect(removal.remove(created.id)).rejects.toMatchObject({
      status: 400,
    });
    expect(fake.deletes).toEqual([]);
    expect(fs.existsSync(loose)).toBe(true);
    expect(library.get(created.id)).not.toBeNull();
  });
});
