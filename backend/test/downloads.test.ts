import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import {
  createLibrary,
  type LibraryItem,
  type LibraryStore,
} from '../src/library.js';
import { parseRelease } from '../src/release.js';
import { score } from '../src/quality.js';
import type {
  Indexer,
  IndexerCandidate,
  IndexerQuery,
} from '../src/indexer.js';
import {
  createDownloads,
  startPoller,
  toBackendPath,
  type DownloadEvent,
  type Downloads,
} from '../src/downloads.js';
import type {
  AddTorrentInput,
  QbtTorrentFile,
  QbtTorrentInfo,
  TorrentClient,
} from '../src/torrent.js';

const GB = 1024 ** 3;
const SAVE_PATH = '/data/torrents';

const MOVIE_FILE: QbtTorrentFile = {
  name: 'The.Matrix.1999.1080p.WEB-DL.H.264-GRP.mkv',
  size: 4 * GB,
};
const RAR_FILE: QbtTorrentFile = {
  name: 'The.Matrix.1999.1080p.WEB-DL.H.264-GRP.rar',
  size: 4 * GB,
};

function defaultInfo(hash: string): QbtTorrentInfo {
  return {
    hash,
    name: 'The.Matrix.1999.1080p',
    state: 'pausedDL',
    progress: 0,
    size: 4 * GB,
    save_path: SAVE_PATH,
    content_path: `${SAVE_PATH}/The.Matrix.1999.1080p`,
    category: 'movies',
  };
}

interface Behavior {
  infos?: Partial<QbtTorrentInfo>[];
  files?: QbtTorrentFile[][];
}

/** Scriptable torrent client: a queue per hash, the last entry repeats. */
class FakeTorrent implements TorrentClient {
  readonly added: AddTorrentInput[] = [];
  readonly started: string[] = [];
  readonly stopped: string[] = [];
  readonly deleted: { hashes: string[]; deleteFiles: boolean }[] = [];
  readonly infoCalls: string[][] = [];
  logins = 0;

  private readonly behaviors = new Map<string, Behavior>();

  setInfos(hash: string, ...infos: Partial<QbtTorrentInfo>[]): void {
    this.behavior(hash).infos = infos;
  }

  setFiles(hash: string, ...lists: QbtTorrentFile[][]): void {
    this.behavior(hash).files = lists;
  }

  private behavior(hash: string): Behavior {
    let behavior = this.behaviors.get(hash);
    if (!behavior) {
      behavior = {};
      this.behaviors.set(hash, behavior);
    }
    return behavior;
  }

  async login(): Promise<void> {
    this.logins += 1;
  }

  async addTorrent(input: AddTorrentInput): Promise<string> {
    this.added.push(input);
    return input.infoHash ?? 'generated-hash';
  }

  async info(hashes?: string | string[]): Promise<QbtTorrentInfo[]> {
    const list =
      hashes === undefined
        ? [...this.behaviors.keys()]
        : Array.isArray(hashes)
          ? hashes
          : [hashes];
    this.infoCalls.push(list);
    return list.map((hash) => {
      const infos = this.behaviors.get(hash)?.infos;
      let next: Partial<QbtTorrentInfo> = {};
      if (infos && infos.length > 1) next = infos.shift() ?? {};
      else if (infos && infos.length === 1) next = infos[0];
      return { ...defaultInfo(hash), ...next };
    });
  }

  async files(hash: string): Promise<QbtTorrentFile[]> {
    const lists = this.behaviors.get(hash)?.files;
    if (!lists || lists.length === 0) return [];
    if (lists.length > 1) return lists.shift() ?? [];
    return lists[0];
  }

  async start(hashes: string | string[]): Promise<void> {
    this.started.push(...(Array.isArray(hashes) ? hashes : [hashes]));
  }

  async stop(hashes: string | string[]): Promise<void> {
    this.stopped.push(...(Array.isArray(hashes) ? hashes : [hashes]));
  }

  async delete(hashes: string | string[], deleteFiles = false): Promise<void> {
    this.deleted.push({
      hashes: Array.isArray(hashes) ? hashes : [hashes],
      deleteFiles,
    });
  }
}

class FakeIndexer implements Indexer {
  readonly queries: IndexerQuery[] = [];
  results: IndexerCandidate[] = [];

  async search(query: IndexerQuery): Promise<IndexerCandidate[]> {
    this.queries.push(query);
    return this.results;
  }
}

function candidate(
  title: string,
  infoHash: string,
  seeders = 10,
): IndexerCandidate {
  const release = parseRelease(title);
  const size = 4 * GB;
  return {
    title,
    size,
    seeders,
    leechers: 0,
    protocol: 'torrent',
    downloadUrl: `https://prowlarr.test/dl/${infoHash}`,
    infoHash,
    indexer: 'TestIndexer',
    release,
    score: score({ release, size, seeders }, 'auto'),
  };
}

let db: Database.Database;
let library: LibraryStore;
let torrent: FakeTorrent;
let indexer: FakeIndexer;
let broadcasts: DownloadEvent[];
let clock: number;
let downloads: Downloads;

function build(): void {
  clock = 0;
  broadcasts = [];
  downloads = createDownloads({
    library,
    indexer,
    torrent,
    savePath: SAVE_PATH,
    downloadDir: SAVE_PATH,
    broadcast: (event) => broadcasts.push(event),
    maxAttempts: 3,
    metadataTimeoutMs: 2000,
    metadataPollMs: 500,
    stallTimeoutMs: 600_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
}

function searchingItem(overrides: Partial<LibraryItem> = {}): LibraryItem {
  const created = library.create({
    tmdbId: 603,
    title: 'The Matrix',
    year: 1999,
    qualityProfile: 'auto',
  });
  return library.update(created.id, {
    mediaState: 'searching',
    selectedInfoHash: 'aaa',
    selectedTitle: 'The.Matrix.1999.1080p.WEB-DL.H.264-GRP',
    selectedQuality: '1080p WEB-DL H.264',
    ...overrides,
  }) as LibraryItem;
}

beforeEach(() => {
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  torrent = new FakeTorrent();
  indexer = new FakeIndexer();
  build();
});

afterEach(() => {
  db.close();
});

describe('startDownload', () => {
  it('adds the magnet, waits for files, pauses to check, then starts', async () => {
    const item = searchingItem();
    torrent.setFiles('aaa', [], [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    expect(torrent.added).toHaveLength(1);
    expect(torrent.added[0]).toMatchObject({
      paused: false,
      savePath: SAVE_PATH,
      category: 'movies',
      infoHash: 'aaa',
    });
    expect(torrent.added[0].source).toContain('magnet:?xt=urn:btih:aaa');
    // Metadata polled until the file list is populated.
    expect(torrent.infoCalls).toHaveLength(1);
    expect(torrent.stopped).toEqual(['aaa']);
    expect(torrent.started).toEqual(['aaa']);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('downloading');
    expect(stored.selectedInfoHash).toBe('aaa');
    expect(stored.error).toBeNull();
  });

  it('ignores items that are not searching', async () => {
    const item = searchingItem({ mediaState: 'requested' });

    await downloads.startDownload(item.id);

    expect(torrent.added).toHaveLength(0);
    expect(library.get(item.id)?.mediaState).toBe('requested');
  });

  it('rejects an unsafe release and tries the next candidate', async () => {
    const item = searchingItem();
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GOOD', 'bbb', 50),
    ];
    torrent.setFiles('aaa', [RAR_FILE]);
    torrent.setFiles('bbb', [RAR_FILE]);

    await downloads.startDownload(item.id);

    expect(torrent.deleted).toEqual([
      { hashes: ['aaa'], deleteFiles: true },
      { hashes: ['bbb'], deleteFiles: true },
    ]);
    // aaa is the stored release; each fallback re-runs the indexer search.
    expect(indexer.queries).toEqual([
      { tmdbId: 603, imdbId: undefined, title: 'The Matrix' },
      { tmdbId: 603, imdbId: undefined, title: 'The Matrix' },
    ]);
    expect(torrent.started).toEqual([]);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('rejected');
    expect(stored.error).toBe('archive-only');
  });

  it('stops after three attempts and marks the item rejected', async () => {
    const item = searchingItem();
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-A', 'bbb', 50),
      candidate('The.Matrix.1999.720p.WEB-DL.H.264-B', 'ccc', 40),
      candidate('The.Matrix.1999.480p.WEB-DL.H.264-C', 'ddd', 30),
    ];
    for (const hash of ['aaa', 'bbb', 'ccc', 'ddd']) {
      torrent.setFiles(hash, [{ name: 'setup.exe', size: 1024 }]);
    }

    await downloads.startDownload(item.id);

    expect(torrent.added).toHaveLength(3);
    expect(torrent.deleted.map((d) => d.hashes[0])).toEqual([
      'aaa',
      'bbb',
      'ccc',
    ]);
    expect(torrent.started).toEqual([]);
    expect(library.get(item.id)?.mediaState).toBe('rejected');
  });

  it('falls back to the next candidate when metadata times out', async () => {
    const item = searchingItem();
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GOOD', 'bbb', 50),
    ];
    torrent.setInfos('aaa', { state: 'metaDL' });
    torrent.setFiles('aaa', []);
    torrent.setFiles('bbb', [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: false }]);
    expect(torrent.started).toEqual(['bbb']);
    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('downloading');
    expect(stored.selectedInfoHash).toBe('bbb');
    expect(stored.selectedTitle).toBe(
      'The.Matrix.1999.1080p.WEB-DL.H.264-GOOD',
    );
    expect(stored.selectedQuality).toBe('1080p WEB-DL H.264');
  });

  it('marks the item stalled when every metadata attempt times out', async () => {
    const item = searchingItem();
    torrent.setInfos('aaa', { state: 'metaDL' });
    torrent.setFiles('aaa', []);

    await downloads.startDownload(item.id);

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('stalled');
    expect(stored.error).toBe('metadata_timeout');
  });

  it('marks the item failed when qBittorrent is unreachable', async () => {
    const item = searchingItem();
    torrent.addTorrent = async () => {
      throw new Error('connection refused');
    };

    await expect(downloads.startDownload(item.id)).rejects.toThrow(
      'connection refused',
    );
    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('failed');
    expect(stored.error).toBe('download_failed');
  });
});

describe('pollDownloads', () => {
  it('broadcasts progress without changing the state mid-download', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'downloading', progress: 0.42 });

    await downloads.pollDownloads();

    expect(broadcasts).toEqual([
      {
        type: 'item.progress',
        itemId: item.id,
        progress: 0.42,
        state: 'downloading',
      },
    ]);
    expect(library.get(item.id)?.mediaState).toBe('downloading');
  });

  it('moves a completed torrent to importing and stores its path', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    const contentPath = `${SAVE_PATH}/The.Matrix.1999.1080p/movie.mkv`;
    torrent.setInfos('aaa', {
      state: 'uploading',
      progress: 1,
      content_path: contentPath,
      save_path: SAVE_PATH,
    });

    await downloads.pollDownloads();

    expect(broadcasts[0]).toMatchObject({
      type: 'item.progress',
      itemId: item.id,
      progress: 1,
      state: 'uploading',
    });
    expect(library.get(item.id)?.mediaState).toBe('importing');
    const stored = db
      .prepare('SELECT download_path FROM items WHERE id = ?')
      .get(item.id) as { download_path: string };
    expect(stored.download_path).toBe(contentPath);
  });

  it('treats a fully downloaded torrent as complete even at stalledUP', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', {
      state: 'stalledUP',
      progress: 1,
      content_path: `${SAVE_PATH}/movie.mkv`,
    });

    await downloads.pollDownloads();

    expect(library.get(item.id)?.mediaState).toBe('importing');
  });

  it('stops a stalled torrent and marks the item stalled', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'stalledDL', progress: 0 });

    await downloads.pollDownloads();

    expect(torrent.stopped).toEqual(['aaa']);
    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('stalled');
    expect(stored.error).toBe('stalled');
  });

  it('tries the next candidate after a stall', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GOOD', 'bbb', 50),
    ];
    torrent.setInfos('aaa', { state: 'stalledDL', progress: 0 });
    torrent.setFiles('bbb', [MOVIE_FILE]);

    await downloads.pollDownloads();

    expect(torrent.stopped).toEqual(['aaa', 'bbb']);
    expect(torrent.started).toEqual(['bbb']);
    expect(torrent.added.map((a) => a.infoHash)).toEqual(['bbb']);
    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('downloading');
    expect(stored.selectedInfoHash).toBe('bbb');
  });

  it('stalls a torrent stuck at zero progress past the timeout', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'downloading', progress: 0 });

    await downloads.pollDownloads();
    expect(library.get(item.id)?.mediaState).toBe('downloading');

    clock += 600_000;
    await downloads.pollDownloads();

    expect(torrent.stopped).toEqual(['aaa']);
    expect(library.get(item.id)?.mediaState).toBe('stalled');
  });
});

describe('startPoller', () => {
  it('polls on an interval and stops cleanly', async () => {
    vi.useFakeTimers();
    let polls = 0;
    const stop = startPoller(async () => {
      polls += 1;
    }, 1000);

    await vi.advanceTimersByTimeAsync(2500);
    expect(polls).toBe(2);

    stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(polls).toBe(2);
    vi.useRealTimers();
  });
});

describe('toBackendPath', () => {
  it('maps qBittorrent /downloads paths to the backend /data/torrents view', () => {
    expect(
      toBackendPath(
        '/downloads/Movie.2024/movie.mkv',
        '/downloads',
        '/data/torrents',
      ),
    ).toBe('/data/torrents/Movie.2024/movie.mkv');
    expect(toBackendPath('/downloads', '/downloads', '/data/torrents')).toBe(
      '/data/torrents',
    );
  });

  it('leaves paths outside the save root untouched', () => {
    expect(
      toBackendPath('/other/movie.mkv', '/downloads', '/data/torrents'),
    ).toBe('/other/movie.mkv');
  });
});
