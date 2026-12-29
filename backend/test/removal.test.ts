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

// --- T7 (S7): partial removal and the remove dialog data ------------------

const MOVIE_DIR = () => path.join(libraryDir, 'media', 'movies', 'Film (2026)');
const VIDEO = () => path.join(MOVIE_DIR(), 'Film (2026).mkv');

function writeFile(file: string, body = 'x'): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}

/**
 * A ready item with a video, a downloaded subtitle and an AI one, all inside
 * its own movie folder — the state the remove dialog talks about.
 */
function readyItem() {
  const library = createLibrary(db);
  const created = library.create({ tmdbId: 603, title: 'Film', year: 2026 });
  const video = writeFile(VIDEO(), 'video-bytes');
  library.update(created.id, {
    mediaState: 'ready',
    subtitleState: 'ready',
    filePath: video,
    selectedInfoHash: 'deadbeef',
    selectedQuality: '1080p WEB-DL',
    downloadPath: path.join(tmp, 'torrents', 'Film.2026'),
  });
  const downloaded = writeFile(
    path.join(MOVIE_DIR(), 'Film (2026).es.srt'),
    'downloaded',
  );
  const ai = writeFile(
    path.join(MOVIE_DIR(), 'Film (2026).es.ai.srt'),
    'ai-transcript',
  );
  const tracks = library.insertTracks(created.id, [
    { language: 'es', path: downloaded, source: 'opensubtitles' },
    { language: 'es', path: ai, source: 'generated', autoGenerated: true },
  ]);
  const removal = createRemoval({ library, torrent: torrentClient, libraryDir });
  return {
    library,
    removal,
    item: library.get(created.id)!,
    ids: { downloaded: tracks[0].id, ai: tracks[1].id },
    files: { video, downloaded, ai },
  };
}

describe('removal preview (S7)', () => {
  it('reports the video size and splits the tracks into the two groups', () => {
    const { removal, item, files, ids } = readyItem();

    const preview = removal.preview(item.id);

    expect(preview.video).toEqual({ sizeBytes: fs.statSync(files.video).size });
    expect(preview.tracks).toEqual([
      {
        id: ids.downloaded,
        language: 'es',
        source: 'opensubtitles',
        autoGenerated: false,
        kind: 'downloaded',
        sizeBytes: 'downloaded'.length,
      },
      {
        id: ids.ai,
        language: 'es',
        source: 'generated',
        autoGenerated: true,
        kind: 'ai',
        sizeBytes: 'ai-transcript'.length,
      },
    ]);
  });

  it('reports no video and no sizes for an item with nothing on disk', () => {
    const library = createLibrary(db);
    const item = library.create({ tmdbId: 603, title: 'Film', year: 2026 });
    library.insertTracks(item.id, [
      { language: 'es', path: path.join(libraryDir, 'gone.es.srt'), source: 'sidecar' },
    ]);
    const removal = createRemoval({ library, torrent: torrentClient, libraryDir });

    const preview = removal.preview(item.id);

    expect(preview.video).toBeNull();
    expect(preview.tracks).toHaveLength(1);
    expect(preview.tracks[0].sizeBytes).toBeNull();
  });

  it('rejects an unknown item', () => {
    const removal = createRemoval({
      library: createLibrary(db),
      torrent: torrentClient,
      libraryDir,
    });
    expect(() => removal.preview(999)).toThrowError(
      expect.objectContaining({ status: 404 }),
    );
  });
});

describe('partial removal (S7)', () => {
  it('keeps the AI subtitles: deletes the video and the downloaded ones, archives the item', async () => {
    const { library, removal, item, ids, files } = readyItem();

    const result = await removal.remove(item.id, {
      deleteVideo: true,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });

    expect(result).toEqual({
      archived: true,
      deletedVideo: true,
      deletedTrackIds: [ids.downloaded],
      keptTrackIds: [ids.ai],
    });
    // Exactly the selected files are gone; the kept one is untouched.
    expect(fs.existsSync(files.video)).toBe(false);
    expect(fs.existsSync(files.downloaded)).toBe(false);
    expect(fs.existsSync(files.ai)).toBe(true);
    expect(fake.deletes).toEqual([{ hashes: 'deadbeef', deleteFiles: true }]);

    const archived = library.get(item.id)!;
    expect(archived).toMatchObject({
      mediaState: 'not-downloaded',
      filePath: null,
      selectedInfoHash: null,
      selectedTitle: null,
      selectedQuality: null,
      downloadPath: null,
      mediaReadyAt: null,
    });
    expect(archived.archivedAt).toBeGreaterThan(0);
    // It left the library listing but its kept track is still there.
    expect(library.list().map((entry) => entry.id)).not.toContain(item.id);
    expect(
      library.list({ includeArchived: true }).map((entry) => entry.id),
    ).toContain(item.id);
    expect(library.listTracks(item.id)).toEqual([
      expect.objectContaining({ id: ids.ai, kept: true, source: 'generated' }),
    ]);
  });

  it('forgets where the partial data was when the media is dropped', async () => {
    const { library, removal, item } = readyItem();
    library.update(item.id, { keptEntries: '["Old"]' });

    await removal.remove(item.id, {
      deleteVideo: true,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });

    expect(library.get(item.id)?.keptEntries).toBeNull();
  });

  it('stops an in-flight download when archiving an item that has no video yet', async () => {
    const { library, removal, item, ids, files } = readyItem();
    // A re-added item that is downloading again: kept AI track, no video yet.
    fs.rmSync(files.video);
    library.update(item.id, {
      mediaState: 'downloading',
      mediaReadyAt: null,
      filePath: null,
    });

    const result = await removal.remove(item.id, {
      deleteVideo: false,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });

    expect(result).toEqual({
      archived: true,
      deletedVideo: false,
      deletedTrackIds: [ids.downloaded],
      keptTrackIds: [ids.ai],
    });
    // The torrent cannot be left behind: archived items are never polled.
    expect(fake.deletes).toEqual([{ hashes: 'deadbeef', deleteFiles: true }]);
    expect(fs.existsSync(files.ai)).toBe(true);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'not-downloaded',
      selectedInfoHash: null,
      downloadPath: null,
    });
  });

  it('keeps the video when only subtitles are deleted and never touches the torrent', async () => {
    const { library, removal, item, files } = readyItem();

    const result = await removal.remove(item.id, {
      deleteVideo: false,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: true,
    });

    expect(result).toMatchObject({
      archived: true,
      deletedVideo: false,
      keptTrackIds: [],
    });
    expect(fs.existsSync(files.video)).toBe(true);
    expect(fs.existsSync(files.downloaded)).toBe(false);
    expect(fs.existsSync(files.ai)).toBe(false);
    expect(fake.deletes).toEqual([]);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'ready',
      filePath: files.video,
      selectedInfoHash: 'deadbeef',
    });
    expect(library.listTracks(item.id)).toEqual([]);
  });

  it('removes the item from the library without deleting any file', async () => {
    const { library, removal, item, files } = readyItem();

    const result = await removal.remove(item.id, {
      deleteVideo: false,
      deleteDownloadedSubtitles: false,
      deleteAiSubtitles: false,
    });

    expect(result.archived).toBe(true);
    for (const file of Object.values(files)) {
      expect(fs.existsSync(file), file).toBe(true);
    }
    expect(fake.deletes).toEqual([]);
    expect(library.listTracks(item.id).map((track) => track.kept)).toEqual([
      true,
      true,
    ]);
  });

  it('resets the subtitle state when every track is deleted and the video stays (R3)', async () => {
    const { library, removal, item, files } = readyItem();

    await removal.remove(item.id, {
      deleteVideo: false,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: true,
    });

    // Nothing is left to subtitle: `ready` would be a lie about this item.
    expect(library.listTracks(item.id)).toEqual([]);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'ready',
      filePath: files.video,
      subtitleState: 'none',
    });
  });

  it('treats a selected subtitle whose file vanished as already deleted (R3)', async () => {
    const { library, removal, item, ids, files } = readyItem();
    // The file is gone (a user, a cleanup job or a broken sidecar): the
    // removal must not fail on a track that has nothing left to delete.
    fs.rmSync(files.downloaded);

    const result = await removal.remove(item.id, {
      deleteVideo: false,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });

    expect(result).toMatchObject({
      archived: true,
      deletedTrackIds: [ids.downloaded],
      keptTrackIds: [ids.ai],
    });
    expect(fs.existsSync(files.video)).toBe(true);
    expect(fs.existsSync(files.ai)).toBe(true);
    expect(library.listTracks(item.id).map((track) => track.id)).toEqual([
      ids.ai,
    ]);
  });

  /**
   * The reference deployment serves `/library` through a mount/symlink, so a
   * stored path and its real path differ. A missing file cannot be realpath'd,
   * which used to fall back to the lexical path and then look like an escape.
   */
  it('treats a vanished subtitle as deleted behind a symlinked library root (R3)', async () => {
    const lexicalRoot = path.join(tmp, 'link');
    const realRoot = path.join(tmp, 'store');
    const realpath = (file: string): string => {
      const abs = path.resolve(file);
      const mapped = abs.startsWith(lexicalRoot)
        ? path.join(realRoot, abs.slice(lexicalRoot.length))
        : abs;
      if (!fs.existsSync(mapped)) throw new Error('ENOENT');
      return mapped;
    };
    const mkdir = (rel: string) =>
      fs.mkdirSync(path.join(realRoot, rel), { recursive: true });
    mkdir(path.join('media', 'movies', 'Film (2026)'));
    const videoAbs = path.join(realRoot, 'media', 'movies', 'Film (2026)', 'Film (2026).mp4');
    fs.writeFileSync(videoAbs, 'video');
    const keepAbs = path.join(realRoot, 'media', 'movies', 'Film (2026)', 'Film (2026).es.ai.srt');
    fs.writeFileSync(keepAbs, 'ai');

    const library = createLibrary(db);
    const created = library.create({ tmdbId: 603, title: 'Film', year: 2026 });
    library.update(created.id, {
      mediaState: 'ready',
      subtitleState: 'ready',
      filePath: path.join(lexicalRoot, 'media', 'movies', 'Film (2026)', 'Film (2026).mp4'),
      selectedInfoHash: 'deadbeef',
    });
    library.insertTracks(created.id, [
      {
        language: 'es',
        path: path.join(lexicalRoot, 'media', 'movies', 'Film (2026)', 'Film (2026).es.srt'),
        source: 'opensubtitles',
      },
      {
        language: 'es',
        path: path.join(lexicalRoot, 'media', 'movies', 'Film (2026)', 'Film (2026).es.ai.srt'),
        source: 'generated',
        autoGenerated: true,
      },
    ]);
    const removal = createRemoval({
      library,
      torrent: torrentClient,
      libraryDir: lexicalRoot,
      realpath,
    });

    const result = await removal.remove(created.id, {
      deleteVideo: false,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });

    expect(result.archived).toBe(true);
    expect(library.listTracks(created.id).map((track) => track.source)).toEqual([
      'generated',
    ]);
    expect(fs.existsSync(keepAbs)).toBe(true);
    expect(fs.existsSync(videoAbs)).toBe(true);
  });

  it('still rejects a subtitle path escape when the file is missing (R3)', async () => {
    const { library, removal, item } = readyItem();
    library.insertTracks(item.id, [
      {
        language: 'es',
        path: path.join(tmp, 'outside', 'gone.srt'),
        source: 'opensubtitles',
      },
    ]);

    await expect(
      removal.remove(item.id, {
        deleteVideo: true,
        deleteDownloadedSubtitles: true,
        deleteAiSubtitles: false,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_path' });

    expect(fs.existsSync(VIDEO())).toBe(true);
    expect(library.get(item.id)!.archivedAt).toBeNull();
  });

  it('drops an upgrade in flight when the movie leaves the library (S8)', async () => {
    const { library, removal, item, files } = readyItem();
    library.update(item.id, {
      upgradeState: 'downloading',
      upgradeInfoHash: 'newbeef',
      upgradeTitle: 'Film.2026.2160p.WEB-DL.H.265-NEW',
      upgradeQuality: '2160p WEB-DL H.265',
    });

    const result = await removal.remove(item.id, {
      deleteVideo: false,
      deleteDownloadedSubtitles: false,
      deleteAiSubtitles: false,
    });

    expect(result.archived).toBe(true);
    // The in-flight download has nowhere to land: its torrent goes with it,
    // and the playable file is untouched.
    expect(fake.deletes).toEqual([
      { hashes: 'newbeef', deleteFiles: true },
    ]);
    expect(fs.existsSync(files.video)).toBe(true);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'ready',
      filePath: files.video,
      upgradeState: null,
      upgradeInfoHash: null,
      upgradeQuality: null,
    });
  });

  it('drops an upgrade in flight on a full removal too (S8)', async () => {
    const { library, removal, item } = readyItem();
    library.update(item.id, {
      upgradeState: 'importing',
      upgradeInfoHash: 'newbeef',
      upgradeDownloadPath: path.join(tmp, 'torrents', 'Film.2026.2160p'),
    });

    await removal.remove(item.id);

    expect(library.get(item.id)).toBeNull();
    expect(fake.deletes).toEqual([
      { hashes: 'deadbeef', deleteFiles: true },
      { hashes: 'newbeef', deleteFiles: true },
    ]);
  });

  it('falls back to the full removal when every group is selected', async () => {
    const { library, removal, item } = readyItem();

    const result = await removal.remove(item.id, {
      deleteVideo: true,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: true,
    });

    expect(result.archived).toBe(false);
    expect(library.get(item.id)).toBeNull();
    expect(fs.existsSync(MOVIE_DIR())).toBe(false);
    expect(library.listTracks(item.id)).toEqual([]);
  });

  it('falls back to the full removal when nothing would be kept', async () => {
    const { library, removal, item } = readyItem();
    // Delete the only AI track first, so "keep AI" keeps nothing at all while
    // the video and the downloaded subtitles are deleted.
    library.deleteTracks(item.id, [library.listTracks(item.id)[1].id]);

    const result = await removal.remove(item.id, {
      deleteVideo: true,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    });

    expect(result.archived).toBe(false);
    expect(library.get(item.id)).toBeNull();
    expect(fs.existsSync(VIDEO())).toBe(false);
  });

  it('rejects a subtitle path outside the library and touches nothing', async () => {
    const { library, removal, item } = readyItem();
    const outside = writeFile(path.join(tmp, 'outside', 'evil.srt'));
    library.insertTracks(item.id, [
      { language: 'es', path: outside, source: 'opensubtitles' },
    ]);

    await expect(
      removal.remove(item.id, {
        deleteVideo: true,
        deleteDownloadedSubtitles: true,
        deleteAiSubtitles: false,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_path' });

    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.existsSync(VIDEO())).toBe(true);
    expect(fake.deletes).toEqual([]);
    expect(library.get(item.id)!.archivedAt).toBeNull();
    expect(library.listTracks(item.id)).toHaveLength(3);
  });

  it('rejects a subtitle path outside the movie folder and touches nothing', async () => {
    const { library, removal, item } = readyItem();
    const other = writeFile(
      path.join(libraryDir, 'media', 'movies', 'Other (2020)', 'x.es.srt'),
    );
    library.insertTracks(item.id, [
      { language: 'es', path: other, source: 'opensubtitles' },
    ]);

    await expect(
      removal.remove(item.id, {
        deleteVideo: true,
        deleteDownloadedSubtitles: true,
        deleteAiSubtitles: false,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_path' });

    expect(fs.existsSync(other)).toBe(true);
    expect(fs.existsSync(VIDEO())).toBe(true);
    expect(fake.deletes).toEqual([]);
  });

  it('does not delete files when the torrent cannot be deleted', async () => {
    const { library, removal, item, files } = readyItem();
    fake.fail = true;

    await expect(
      removal.remove(item.id, {
        deleteVideo: true,
        deleteDownloadedSubtitles: true,
        deleteAiSubtitles: false,
      }),
    ).rejects.toMatchObject({ status: 502, code: 'torrent_delete_failed' });

    expect(fs.existsSync(files.video)).toBe(true);
    expect(fs.existsSync(files.downloaded)).toBe(true);
    expect(library.get(item.id)!.archivedAt).toBeNull();
  });
});
