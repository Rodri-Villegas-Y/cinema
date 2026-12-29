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
  PUBLIC_TRACKERS,
  startPoller,
  toBackendPath,
  type DownloadEvent,
  type Downloads,
} from '../src/downloads.js';
import { createEvents, type Events } from '../src/events.js';
import { QbtError } from '../src/torrent.js';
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
    completed: 0,
    amount_left: 4 * GB,
    eta: 0,
    save_path: SAVE_PATH,
    content_path: `${SAVE_PATH}/The.Matrix.1999.1080p`,
    category: 'movies',
    ratio: 0,
    seeding_time: 0,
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
  readonly forced: { hashes: string[]; value: boolean }[] = [];
  readonly deleted: { hashes: string[]; deleteFiles: boolean }[] = [];
  readonly infoCalls: string[][] = [];
  logins = 0;
  /** Make every add fail, as qBittorrent being down would. */
  failAdds = false;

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
    if (this.failAdds) throw new QbtError('qbittorrent down', 500);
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

  async forceStart(hashes: string | string[], value = true): Promise<void> {
    this.forced.push({
      hashes: Array.isArray(hashes) ? hashes : [hashes],
      value,
    });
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

interface FetchCall {
  url: string;
  redirect?: 'follow' | 'error' | 'manual';
}

type FetchHandler = (url: string) => Response | Promise<Response>;

function candidate(
  title: string,
  infoHash: string,
  seeders = 10,
  magnetUrl: string | null = null,
  found: 'id' | 'text' = 'text',
): IndexerCandidate {
  const release = parseRelease(title);
  const size = 4 * GB;
  return {
    title,
    found,
    size,
    seeders,
    leechers: 0,
    protocol: 'torrent',
    downloadUrl: `https://prowlarr.test/dl/${infoHash}`,
    magnetUrl,
    infoHash,
    indexer: 'TestIndexer',
    release,
    score: score({ release, size, seeders }, 'auto'),
  };
}

const MAGNET_1982 =
  'magnet:?xt=urn:btih:aaa&dn=Blade%20Runner%201982&tr=udp%3A%2F%2Freal%3A1';

let db: Database.Database;
let library: LibraryStore;
let torrent: FakeTorrent;
let indexer: FakeIndexer;
let broadcasts: DownloadEvent[];
let clock: number;
let downloads: Downloads;
let itemEvents: Events;
let fetchCalls: FetchCall[];
let fetchHandler: FetchHandler;
let reported: unknown[];

function build(): void {
  clock = 0;
  broadcasts = [];
  fetchCalls = [];
  reported = [];
  fetchHandler = () => new Response('not found', { status: 404 });
  itemEvents = createEvents({ db, now: () => clock });
  downloads = createDownloads({
    events: itemEvents,
    library,
    indexer,
    torrent,
    // T1/S1 + L6: the fallback chain searches the same title variants the
    // request did, so a retry reaches the text-only indexers again.
    tmdb: {
      movieDetails: async () => ({
        imdbId: 'tt0133093',
        title: 'The Matrix',
        originalTitle: 'Matrix',
        year: 1999,
      }),
      englishTitle: async () => 'The Matrix',
    },
    savePath: SAVE_PATH,
    downloadDir: SAVE_PATH,
    broadcast: (event) => broadcasts.push(event),
    fetch: async (url, init) => {
      fetchCalls.push({ url, redirect: init?.redirect });
      return fetchHandler(url);
    },
    maxAttempts: 3,
    metadataTimeoutMs: 2000,
    metadataPollMs: 500,
    stallTimeoutMs: 600_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    onError: (error) => reported.push(error),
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

  it('force-starts the torrent so qBittorrent queueing cannot starve its metadata', async () => {
    const item = searchingItem();
    torrent.setFiles('aaa', [], [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    // Forced right after the add (a queued magnet never fetches metadata).
    expect(torrent.forced[0]).toEqual({ hashes: ['aaa'], value: true });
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
    // aaa is the stored release; each fallback re-runs the indexer search,
    // with the same title variants the request searched (L6).
    expect(indexer.queries).toEqual([
      {
        tmdbId: 603,
        imdbId: 'tt0133093',
        year: 1999,
        title: 'The Matrix',
        altTitles: ['Matrix', 'The Matrix'],
      },
      {
        tmdbId: 603,
        imdbId: 'tt0133093',
        year: 1999,
        title: 'The Matrix',
        altTitles: ['Matrix', 'The Matrix'],
      },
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

    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: true }]);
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

  it('deletes a stalled torrent and marks the item stalled', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'stalledDL', progress: 0 });

    await downloads.pollDownloads();
    clock += 600_000;
    await downloads.pollDownloads();

    // A stalled torrent that never delivered bytes is junk: remove it (and
    // its empty files) instead of leaving it stopped in the session.
    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: true }]);
    expect(torrent.stopped).toEqual([]);
    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('stalled');
    expect(stored.error).toBe('stalled');
  });

  it('keeps the files of a stalled torrent that already has data', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'stalledDL', progress: 0.3 });

    await downloads.pollDownloads();
    clock += 600_000;
    await downloads.pollDownloads();

    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: false }]);
    expect(library.get(item.id)?.mediaState).toBe('stalled');
  });

  it('tries the next candidate after a stall', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GOOD', 'bbb', 50),
    ];
    torrent.setInfos('aaa', { state: 'stalledDL', progress: 0 });
    torrent.setFiles('bbb', [MOVIE_FILE]);

    await downloads.pollDownloads();
    clock += 600_000;
    await downloads.pollDownloads();

    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: true }]);
    expect(torrent.stopped).toEqual(['bbb']);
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

    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: true }]);
    expect(library.get(item.id)?.mediaState).toBe('stalled');
  });

  it('does not stall a torrent that is only waiting in qBittorrent\'s queue', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'queuedDL', progress: 0 });

    await downloads.pollDownloads();
    clock += 600_000;
    await downloads.pollDownloads();
    clock += 600_000;
    await downloads.pollDownloads();

    expect(torrent.deleted).toEqual([]);
    expect(library.get(item.id)?.mediaState).toBe('downloading');
  });

  it('counts a stoppedUP torrent as complete', async () => {
    // qBittorrent 5.x renamed the paused states: pausedUP → stoppedUP. Such a
    // torrent can report progress just under 1 (skipped/excluded files), so
    // the state alone must mean "done".
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', {
      state: 'stoppedUP',
      progress: 0.99,
      content_path: `${SAVE_PATH}/The.Matrix.1999.1080p`,
    });

    await downloads.pollDownloads();

    expect(library.get(item.id)?.mediaState).toBe('importing');
  });
});

describe('download progress snapshot (S2)', () => {
  const SIZE = 2_300_000_000;
  const DONE = 1_400_000_000;

  it('keeps the latest measurement readable over REST', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', {
      state: 'downloading',
      progress: 0.62,
      size: SIZE,
      completed: DONE,
      amount_left: SIZE - DONE,
      eta: 360,
    });

    await downloads.pollDownloads();

    expect(downloads.progressFor(item.id)).toEqual({
      fraction: 0.62,
      downloadedBytes: DONE,
      totalBytes: SIZE,
      etaSeconds: 360,
    });
  });

  it('derives the downloaded bytes when qBittorrent reports none', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', {
      state: 'downloading',
      progress: 0.5,
      size: 1000,
      completed: 0,
      amount_left: 0,
      eta: 0,
    });

    await downloads.pollDownloads();

    expect(downloads.progressFor(item.id)).toEqual({
      fraction: 0.5,
      downloadedBytes: 500,
      totalBytes: 1000,
      etaSeconds: null,
    });
  });

  it('treats qBittorrent\'s infinity eta as an unknown estimate', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', {
      state: 'downloading',
      progress: 0.1,
      eta: 8640000,
    });

    await downloads.pollDownloads();

    expect(downloads.progressFor(item.id)?.etaSeconds).toBeNull();
  });

  it('has no snapshot for an item it never polled', () => {
    expect(downloads.progressFor(4242)).toBeNull();
  });

  it('drops the snapshot once the download completes', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', {
      state: 'uploading',
      progress: 1,
      content_path: `${SAVE_PATH}/movie.mkv`,
    });

    await downloads.pollDownloads();

    expect(downloads.progressFor(item.id)).toBeNull();
  });

  it('drops the snapshot when the download stalls', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'stalledDL', progress: 0.3 });

    await downloads.pollDownloads();
    clock += 600_000;
    await downloads.pollDownloads();

    expect(downloads.progressFor(item.id)).toBeNull();
  });
});

describe('download source resolution', () => {
  it('uses the stored indexer magnet as is, without a network call', async () => {
    const item = searchingItem({ selectedMagnetUrl: MAGNET_1982 });
    torrent.setFiles('aaa', [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    expect(fetchCalls).toEqual([]);
    expect(torrent.added[0].source).toBe(MAGNET_1982);
    expect(torrent.added[0].file).toBeUndefined();
  });

  it('resolves a Prowlarr magnet proxy url that redirects to a magnet', async () => {
    const proxy = 'http://prowlarr:9696/1/download?apikey=k&link=blade';
    const item = searchingItem({ selectedMagnetUrl: proxy });
    torrent.setFiles('aaa', [MOVIE_FILE]);
    fetchHandler = () =>
      new Response(null, {
        status: 302,
        headers: { location: MAGNET_1982 },
      });

    await downloads.startDownload(item.id);

    // Never follow the redirect: the Location holds the real magnet.
    expect(fetchCalls).toEqual([{ url: proxy, redirect: 'manual' }]);
    expect(torrent.added[0].source).toBe(MAGNET_1982);
  });

  it('passes a resolved .torrent body as a file to qBittorrent', async () => {
    const proxy = 'http://prowlarr:9696/1/download?apikey=k&link=file';
    const item = searchingItem({ selectedMagnetUrl: proxy });
    torrent.setFiles('aaa', [MOVIE_FILE]);
    const body = new TextEncoder().encode(
      'd8:announce36:http://tracker.test:6969/announce4:infod4:name',
    );
    fetchHandler = () =>
      new Response(body, {
        status: 200,
        headers: { 'content-type': 'application/x-bittorrent' },
      });

    await downloads.startDownload(item.id);

    const added = torrent.added[0];
    expect(added.source).toBeUndefined();
    expect(added.file?.name).toMatch(/\.torrent$/);
    expect(Array.from(added.file?.data ?? [])).toEqual(Array.from(body));
    expect(added.infoHash).toBe('aaa');
  });

  it('recognizes a torrent body by its leading d8: marker', async () => {
    const proxy = 'http://prowlarr:9696/1/download?apikey=k&link=file';
    const item = searchingItem({ selectedMagnetUrl: proxy });
    torrent.setFiles('aaa', [MOVIE_FILE]);
    fetchHandler = () =>
      new Response(new TextEncoder().encode('d8:announce4:http4:infod'), {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      });

    await downloads.startDownload(item.id);

    expect(torrent.added[0].file?.data.byteLength).toBeGreaterThan(0);
    expect(torrent.added[0].source).toBeUndefined();
  });

  it('falls back to the bare hash plus public trackers', async () => {
    const item = searchingItem();
    torrent.setFiles('aaa', [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    const source = torrent.added[0].source ?? '';
    expect(source.startsWith('magnet:?xt=urn:btih:aaa')).toBe(true);
    // A tracker-less magnet never finds peers (live test: 0 real trackers).
    for (const tracker of PUBLIC_TRACKERS) {
      expect(source).toContain(`tr=${encodeURIComponent(tracker)}`);
    }
  });

  it('falls back to the trackers when the proxy url cannot be resolved', async () => {
    const item = searchingItem({
      selectedMagnetUrl: 'http://prowlarr:9696/1/download?apikey=k&link=gone',
    });
    torrent.setFiles('aaa', [MOVIE_FILE]);
    fetchHandler = () => {
      throw new Error('connect ECONNREFUSED');
    };

    await downloads.startDownload(item.id);

    expect(reported).toHaveLength(1);
    expect(torrent.added[0].source).toContain('xt=urn:btih:aaa');
    expect(torrent.added[0].source).toContain(
      `tr=${encodeURIComponent(PUBLIC_TRACKERS[0])}`,
    );
  });

  it('resolves the proxy url of a fallback candidate', async () => {
    const item = searchingItem();
    const proxy = 'http://prowlarr:9696/1/download?apikey=k&link=good';
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GOOD', 'bbb', 50, proxy),
    ];
    torrent.setFiles('aaa', [RAR_FILE]);
    torrent.setFiles('bbb', [MOVIE_FILE]);
    fetchHandler = () =>
      new Response(null, {
        status: 301,
        headers: { location: MAGNET_1982 },
      });

    await downloads.startDownload(item.id);

    expect(fetchCalls.map((call) => call.url)).toEqual([proxy]);
    expect(torrent.added[1].source).toBe(MAGNET_1982);
  });

  it('passes a torrent-file url through when there is no hash to fall back to', async () => {
    const item = searchingItem();
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-NOHASH', '', 50),
    ];
    // The stored release is unsafe, so the search candidate is tried next.
    torrent.setFiles('aaa', [RAR_FILE]);
    fetchHandler = () => new Response('nope', { status: 500 });

    await downloads.startDownload(item.id);

    expect(torrent.added[1].source).toBe('https://prowlarr.test/dl/');
  });
});

describe('download failures', () => {
  it('never classifies a 409 as qbt_unavailable', async () => {
    const item = searchingItem();
    torrent.addTorrent = async () => {
      throw new QbtError('qBittorrent 409 for /api/v2/torrents/add', 409);
    };

    await expect(downloads.startDownload(item.id)).rejects.toBeInstanceOf(
      QbtError,
    );

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('failed');
    expect(stored.error).toBe('download_failed');
  });

  it('reports a 5xx as qbt_unavailable', async () => {
    const item = searchingItem();
    torrent.addTorrent = async () => {
      throw new QbtError('qBittorrent 502 for /api/v2/torrents/add', 502);
    };

    await expect(downloads.startDownload(item.id)).rejects.toBeInstanceOf(
      QbtError,
    );

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('failed');
    expect(stored.error).toBe('qbt_unavailable');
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

  it('maps /downloads into the separate LIBRARY_DIR torrents tree', () => {
    // Storage split: config lives in DATA_DIR, downloads in LIBRARY_DIR
    // (mounted at /library, one filesystem with media/ so hardlinks work).
    expect(
      toBackendPath(
        '/downloads/Movie.2024/movie.mkv',
        '/downloads',
        '/library/torrents',
      ),
    ).toBe('/library/torrents/Movie.2024/movie.mkv');
  });
});

describe('item events (T17)', () => {
  type Line = [string, string, string];

  function lines(itemId: number): Line[] {
    return itemEvents
      .list(itemId)
      .map((event) => [event.stage, event.level, event.message]);
  }

  it('records the add, the metadata wait and the start', async () => {
    const item = searchingItem();
    torrent.setFiles('aaa', [], [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    expect(lines(item.id)).toEqual([
      ['download', 'info', 'Torrent added (attempt 1 of 3)'],
      ['download', 'info', 'Waiting for metadata'],
      ['download', 'info', 'Metadata received: 1 files'],
      ['download', 'info', 'Download started'],
    ]);
  });

  it('records a rejected release and the next attempt as a warning', async () => {
    const item = searchingItem();
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GOOD', 'bbb', 50),
    ];
    torrent.setFiles('aaa', [RAR_FILE]);
    torrent.setFiles('bbb', [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    expect(lines(item.id)).toEqual([
      ['download', 'info', 'Torrent added (attempt 1 of 3)'],
      ['download', 'info', 'Waiting for metadata'],
      ['download', 'info', 'Metadata received: 1 files'],
      ['download', 'warn', 'Release rejected: archive-only'],
      ['download', 'info', 'Torrent added (attempt 2 of 3)'],
      ['download', 'info', 'Waiting for metadata'],
      ['download', 'info', 'Metadata received: 1 files'],
      ['download', 'info', 'Download started'],
    ]);
  });

  it('warns that no peers answered before the next release', async () => {
    const item = searchingItem();
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GOOD', 'bbb', 50),
    ];
    torrent.setInfos('aaa', { state: 'metaDL' });
    torrent.setFiles('aaa', []);
    torrent.setFiles('bbb', [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    expect(lines(item.id)).toContainEqual([
      'download',
      'warn',
      'No peers answered in 2 s, trying the next release',
    ]);
  });

  it('reports a dead swarm as a stalled download', async () => {
    const item = searchingItem();
    torrent.setInfos('aaa', { state: 'metaDL' });
    torrent.setFiles('aaa', []);

    await downloads.startDownload(item.id);

    const last = lines(item.id).slice(-1)[0];
    expect(last).toEqual([
      'download',
      'error',
      'Download stalled: no metadata after 2 s',
    ]);
  });

  it('records the progress milestones once each per session', async () => {
    const item = searchingItem({ mediaState: 'downloading' });

    for (const progress of [0.3, 0.31, 0.6, 0.61, 0.8, 0.99]) {
      torrent.setInfos('aaa', { state: 'downloading', progress });
      await downloads.pollDownloads();
    }

    expect(lines(item.id)).toEqual([
      ['download', 'info', 'Download progress: 25%'],
      ['download', 'info', 'Download progress: 50%'],
      ['download', 'info', 'Download progress: 75%'],
    ]);
  });

  it('records the qBittorrent queue once while it waits', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'queuedDL', progress: 0 });

    await downloads.pollDownloads();
    clock += 300_000;
    await downloads.pollDownloads();

    expect(lines(item.id)).toEqual([
      ['download', 'info', "Waiting in qBittorrent's queue"],
    ]);
  });

  it('records a stalled download with its reason', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'stalledDL', progress: 0 });

    await downloads.pollDownloads();
    clock += 600_000;
    await downloads.pollDownloads();

    expect(lines(item.id)).toContainEqual([
      'download',
      'warn',
      'Download stalled: no peers sending data',
    ]);
  });

  it('records a completed download', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', { state: 'uploading', progress: 1 });

    await downloads.pollDownloads();

    expect(lines(item.id)).toContainEqual([
      'download',
      'info',
      'Download complete',
    ]);
  });

  it('never records a magnet url, a hash or an absolute path', async () => {
    const item = searchingItem({ selectedMagnetUrl: MAGNET_1982 });
    torrent.setFiles('aaa', [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    for (const [, , message] of lines(item.id)) {
      expect(message).not.toContain('magnet:');
      expect(message).not.toContain('aaa');
      expect(message).not.toContain(SAVE_PATH);
      expect(message).not.toContain('http');
    }
  });
});

// --- S8: "look for a better version" ---------------------------------------

/** A playable item with an upgrade the route already picked. */
function upgradingItem(overrides: Partial<LibraryItem> = {}): LibraryItem {
  const created = library.create({
    tmdbId: 603,
    title: 'The Matrix',
    year: 1999,
    qualityProfile: 'auto',
  });
  return library.update(created.id, {
    mediaState: 'ready',
    subtitleState: 'ready',
    filePath: '/library/media/movies/The Matrix (1999)/The Matrix (1999).mkv',
    selectedInfoHash: 'aaa',
    selectedTitle: 'The.Matrix.1999.720p.WEB-DL.H.264-GRP',
    selectedQuality: '720p WEB-DL H.264',
    upgradeState: 'searching',
    upgradeInfoHash: 'bbb',
    upgradeTitle: 'The.Matrix.1999.1080p.WEB-DL.H.264-GRP',
    upgradeQuality: '1080p WEB-DL H.264',
    ...overrides,
  }) as LibraryItem;
}

describe('startUpgrade (S8)', () => {
  it('downloads the picked release while the item stays playable', async () => {
    const item = upgradingItem();
    torrent.setFiles('bbb', [], [MOVIE_FILE]);

    await downloads.startUpgrade(item.id);

    expect(torrent.added).toHaveLength(1);
    expect(torrent.added[0]).toMatchObject({
      paused: false,
      savePath: SAVE_PATH,
      category: 'movies',
      infoHash: 'bbb',
    });
    expect(torrent.started).toEqual(['bbb']);

    const stored = library.get(item.id) as LibraryItem;
    // The media fields are what the player reads right now: untouched.
    expect(stored.mediaState).toBe('ready');
    expect(stored.filePath).toBe(item.filePath);
    expect(stored.selectedInfoHash).toBe('aaa');
    expect(stored.upgradeState).toBe('downloading');
    expect(stored.upgradeInfoHash).toBe('bbb');
  });

  it('ignores an item that has no upgrade in flight', async () => {
    const item = upgradingItem({ upgradeState: null });

    await downloads.startUpgrade(item.id);

    expect(torrent.added).toEqual([]);
    expect(library.get(item.id)?.upgradeState).toBeNull();
  });

  it('clears the upgrade and keeps the old file when no release is usable', async () => {
    const item = upgradingItem();
    torrent.setFiles('bbb', [RAR_FILE]);

    await downloads.startUpgrade(item.id);

    const stored = library.get(item.id) as LibraryItem;
    // A failed upgrade must never make a playable movie worse.
    expect(stored.mediaState).toBe('ready');
    expect(stored.filePath).toBe(item.filePath);
    expect(stored.selectedInfoHash).toBe('aaa');
    expect(stored.upgradeState).toBeNull();
    expect(stored.upgradeInfoHash).toBeNull();
    expect(stored.upgradeTitle).toBeNull();
  });

  it('keeps the item ready when qBittorrent is unreachable', async () => {
    const item = upgradingItem();
    torrent.failAdds = true;

    await expect(downloads.startUpgrade(item.id)).rejects.toBeTruthy();

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('ready');
    expect(stored.upgradeState).toBeNull();
  });
});

describe('pollUpgrades (S8)', () => {
  it('moves a completed upgrade to importing and stores its path', async () => {
    const item = upgradingItem({ upgradeState: 'downloading' });
    const contentPath = `${SAVE_PATH}/The.Matrix.1999.1080p/movie.mkv`;
    torrent.setInfos('bbb', {
      state: 'uploading',
      progress: 1,
      content_path: contentPath,
    });

    await downloads.pollUpgrades();

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('ready');
    expect(stored.filePath).toBe(item.filePath);
    expect(stored.upgradeState).toBe('importing');
    expect(stored.upgradeDownloadPath).toBe(contentPath);
  });

  it('keeps the upgrade progress readable over REST', async () => {
    const item = upgradingItem({ upgradeState: 'downloading' });
    torrent.setInfos('bbb', {
      state: 'downloading',
      progress: 0.25,
      size: 4 * GB,
      completed: GB,
      eta: 120,
    });

    await downloads.pollUpgrades();

    expect(downloads.upgradeProgressFor(item.id)).toEqual({
      fraction: 0.25,
      downloadedBytes: GB,
      totalBytes: 4 * GB,
      etaSeconds: 120,
    });
    // The media progress stays empty: the item is not downloading media.
    expect(downloads.progressFor(item.id)).toBeNull();
  });

  it('falls back to another strictly better release', async () => {
    const item = upgradingItem({ upgradeState: 'downloading' });
    indexer.results = [
      // Not better than the current 720p WEB-DL: never a fallback (S8).
      candidate('The.Matrix.1999.720p.WEB-DL.H.264-SAME', 'ddd', 99),
      candidate('The.Matrix.1999.1080p.BluRay.H.264-GOOD', 'ccc', 40),
    ];
    torrent.setInfos('bbb', { state: 'stalledDL', progress: 0 });
    torrent.setFiles('ccc', [MOVIE_FILE]);

    await downloads.pollUpgrades();
    clock += 600_000;
    await downloads.pollUpgrades();

    expect(torrent.added.map((entry) => entry.infoHash)).toEqual(['ccc']);
    const stored = library.get(item.id) as LibraryItem;
    expect(stored.upgradeState).toBe('downloading');
    expect(stored.upgradeInfoHash).toBe('ccc');
    expect(stored.mediaState).toBe('ready');
  });

  it('drops the upgrade when every attempt stalls', async () => {
    const item = upgradingItem({ upgradeState: 'downloading' });
    torrent.setInfos('bbb', { state: 'stalledDL', progress: 0 });

    await downloads.pollUpgrades();
    clock += 600_000;
    await downloads.pollUpgrades();

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.mediaState).toBe('ready');
    expect(stored.filePath).toBe(item.filePath);
    expect(stored.upgradeState).toBeNull();
    expect(downloads.upgradeProgressFor(item.id)).toBeNull();
  });

  it('recovers an upgrade that a restart left in searching', async () => {
    // The route stores `searching` and starts the download afterwards; a
    // restart in that window leaves a state nothing else ever polls, and the
    // route can only answer `upgrade_in_progress` while it is set.
    const item = upgradingItem({ upgradeState: 'searching' });

    await downloads.pollUpgrades();

    const stored = library.get(item.id) as LibraryItem;
    expect(stored).toMatchObject({
      mediaState: 'ready',
      filePath: item.filePath,
      selectedInfoHash: 'aaa',
      selectedQuality: '720p WEB-DL H.264',
      upgradeState: null,
      upgradeInfoHash: null,
      upgradeTitle: null,
      upgradeQuality: null,
    });
    // The half-added upgrade torrent goes; the torrent the item plays stays.
    expect(torrent.deleted).toEqual([{ hashes: ['bbb'], deleteFiles: true }]);
    expect(torrent.added).toEqual([]);
    expect(downloads.upgradeProgressFor(item.id)).toBeNull();
  });

  it('leaves an upgrade this process is still starting alone', async () => {
    // `searching` is legitimate while the route's start is in flight (the
    // metadata wait lasts up to 180 s); only a lost session is stale.
    const item = upgradingItem();
    torrent.setFiles('bbb', [], [MOVIE_FILE]);

    const starting = downloads.startUpgrade(item.id);
    await downloads.pollUpgrades();
    await starting;

    const stored = library.get(item.id) as LibraryItem;
    expect(stored.upgradeState).toBe('downloading');
    expect(stored.upgradeInfoHash).toBe('bbb');
    expect(torrent.deleted).toEqual([]);
  });

  it('never polls a media download or the other way around', async () => {
    const media = searchingItem({ mediaState: 'downloading' });
    const upgrade = upgradingItem({ upgradeState: 'downloading' });
    torrent.setInfos('aaa', { state: 'downloading', progress: 0.5 });
    torrent.setInfos('bbb', { state: 'downloading', progress: 0.5 });

    await downloads.pollUpgrades();
    expect(broadcasts.map((event) => event.itemId)).toEqual([upgrade.id]);

    broadcasts.length = 0;
    await downloads.pollDownloads();
    expect(broadcasts.map((event) => event.itemId)).toEqual([media.id]);
  });
});

// --- L6: the fallback chain prefers what the id indexers know --------------

describe('fallback chain (L6)', () => {
  it('searches the same title variants the request searched', async () => {
    const item = searchingItem();
    torrent.setFiles('aaa', [RAR_FILE]);
    indexer.results = [
      candidate('The.Matrix.1999.1080p.WEB-DL.H.264-GOOD', 'bbb', 50),
    ];
    torrent.setFiles('bbb', [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    // The retry no longer searches the localized title alone: a text-only
    // indexer that answered the original/English name answers it again.
    expect(indexer.queries).toEqual([
      {
        tmdbId: 603,
        imdbId: 'tt0133093',
        year: 1999,
        title: 'The Matrix',
        altTitles: ['Matrix', 'The Matrix'],
      },
    ]);
  });

  it('prefers an id-found release over a better-scoring text-only one', async () => {
    const item = searchingItem();
    torrent.setFiles('aaa', [RAR_FILE]);
    const byId = candidate(
      'The.Matrix.1999.1080p.BluRay.H.264-YIFY',
      'bbb',
      8,
      null,
      'id',
    );
    const textOnly = candidate(
      'The.Matrix.1999.1080p.WEB-DL.H.264-PiRaTeS',
      'ccc',
      40,
      null,
      'text',
    );
    // Auto ranks WEB-DL above BluRay, so the text-only name scores higher...
    expect(textOnly.score).toBeGreaterThan(byId.score);
    indexer.results = [textOnly, byId];
    torrent.setFiles('bbb', [MOVIE_FILE]);
    torrent.setFiles('ccc', [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    // ...and the retry still takes the id-found torrent.
    expect(torrent.added.map((entry) => entry.infoHash)).toEqual([
      'aaa',
      'bbb',
    ]);
    expect(library.get(item.id)?.selectedInfoHash).toBe('bbb');
  });

  it('takes a text-only release when no id-found candidate is left', async () => {
    const item = searchingItem();
    torrent.setFiles('aaa', [RAR_FILE]);
    const textOnly = candidate(
      'The.Matrix.1999.1080p.WEB-DL.H.264-PiRaTeS',
      'ccc',
      40,
      null,
      'text',
    );
    indexer.results = [textOnly];
    torrent.setFiles('ccc', [MOVIE_FILE]);

    await downloads.startDownload(item.id);

    expect(torrent.added.map((entry) => entry.infoHash)).toEqual([
      'aaa',
      'ccc',
    ]);
  });
});

describe('automatic start (stalled auto-retry S5, S6)', () => {
  it('ignores a second start while the first run is still going', async () => {
    const item = searchingItem();
    torrent.setInfos('aaa', { state: 'metaDL' });
    torrent.setFiles('aaa', []);

    // Both calls race: the first one is waiting for metadata when the
    // second arrives (a click on Download during an automatic retry).
    await Promise.all([
      downloads.startDownload(item.id),
      downloads.startDownload(item.id),
    ]);

    // One run adds the stored release once (the indexer has no other
    // candidate); two interleaved runs would add it twice.
    expect(torrent.added).toHaveLength(1);
  });

  it('records a quiet run as its outcome line, not the torrent chain', async () => {
    const item = searchingItem();
    torrent.setInfos('aaa', { state: 'metaDL' });
    torrent.setFiles('aaa', []);

    await downloads.startDownload(item.id, { automatic: true });

    const messages = itemEvents.list(item.id).map((event) => event.message);
    expect(messages.some((m) => m.startsWith('Torrent added'))).toBe(false);
    expect(messages).not.toContain('Waiting for metadata');
    expect(messages.some((m) => m.startsWith('No peers answered'))).toBe(false);
    expect(messages).toContain('Download stalled: no metadata after 2 s');
    // The state machine itself is unchanged.
    expect(library.get(item.id)?.mediaState).toBe('stalled');
    expect(torrent.added).toHaveLength(1);
  });

  it('still reports the start of a quiet run that succeeds', async () => {
    const item = searchingItem();
    torrent.setFiles('aaa', [], [MOVIE_FILE]);

    await downloads.startDownload(item.id, { automatic: true });

    const messages = itemEvents.list(item.id).map((event) => event.message);
    expect(messages).toContain('Download started');
    expect(messages.some((m) => m.startsWith('Torrent added'))).toBe(false);
    expect(library.get(item.id)?.mediaState).toBe('downloading');
  });
});

describe('a release the user chose (advanced download)', () => {
  const other = (hash = 'bbb') =>
    candidate('The.Matrix.1999.1080p.BluRay.H.264-OTHER', hash);
  const messages = (id: number) => itemEvents.list(id).map((e) => e.message);

  /** Let a run that is parked on a gated sleep advance. */
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  /** Rebuild the service so every metadata wait parks until `tick()`. */
  function gated(): { tick(): Promise<void> } {
    let parked: (() => void)[] = [];
    downloads = createDownloads({
      events: itemEvents,
      library,
      indexer,
      torrent,
      savePath: SAVE_PATH,
      downloadDir: SAVE_PATH,
      metadataTimeoutMs: 2000,
      metadataPollMs: 500,
      now: () => clock,
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          parked.push(() => {
            clock += ms;
            resolve();
          });
        }),
      onError: (error) => reported.push(error),
    });
    return {
      async tick() {
        const wake = parked;
        parked = [];
        for (const resolve of wake) resolve();
        await flush();
      },
    };
  }

  it('keeps waiting for its peers past the metadata timeout', async () => {
    const item = searchingItem({ selectedManual: true });
    indexer.results = [other()];
    torrent.setFiles('aaa', ...Array.from({ length: 20 }, () => []), [
      MOVIE_FILE,
    ]);

    await downloads.startDownload(item.id);

    expect(clock).toBe(10_000);
    expect(torrent.added.map((add) => add.infoHash)).toEqual(['aaa']);
    expect(torrent.deleted).toEqual([]);
    expect(indexer.queries).toEqual([]);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'downloading',
      selectedInfoHash: 'aaa',
      selectedManual: true,
    });
    expect(messages(item.id)).toEqual([
      'Torrent added (chosen release)',
      'Waiting for metadata',
      'No peers answered in 2 s, still waiting for the chosen release',
      'Metadata received: 1 files',
      'Download started',
    ]);
  });

  it('keeps a stalled torrent instead of switching release', async () => {
    const item = searchingItem({
      mediaState: 'downloading',
      selectedManual: true,
    });
    indexer.results = [other()];
    torrent.setInfos('aaa', { state: 'stalledDL', progress: 0.4 });

    await downloads.pollDownloads();
    await downloads.pollDownloads();

    expect(torrent.deleted).toEqual([]);
    expect(torrent.added).toEqual([]);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'downloading',
      selectedInfoHash: 'aaa',
      error: null,
    });
    expect(
      messages(item.id).filter((m) => m.includes('still waiting')),
    ).toEqual(['No peers sending data, still waiting for the chosen release']);
  });

  it('keeps a torrent at zero bytes past the stall timeout', async () => {
    const item = searchingItem({
      mediaState: 'downloading',
      selectedManual: true,
    });
    torrent.setInfos('aaa', { state: 'downloading', progress: 0 });

    await downloads.pollDownloads();
    clock += 600_000;
    await downloads.pollDownloads();

    expect(torrent.deleted).toEqual([]);
    expect(library.get(item.id)?.mediaState).toBe('downloading');
  });

  it('rejects an unsafe chosen release without trying another', async () => {
    const item = searchingItem({ selectedManual: true });
    indexer.results = [other()];
    torrent.setFiles('aaa', [RAR_FILE]);

    await downloads.startDownload(item.id);

    expect(torrent.added.map((add) => add.infoHash)).toEqual(['aaa']);
    expect(library.get(item.id)?.mediaState).toBe('rejected');
  });

  it('replaces an automatic run that is still waiting for metadata', async () => {
    const gate = gated();
    const item = searchingItem();
    const first = downloads.startDownload(item.id);
    await flush();

    library.update(item.id, { selectedInfoHash: 'ccc', selectedManual: true });
    torrent.setFiles('ccc', [MOVIE_FILE]);
    await downloads.startDownload(item.id);
    await gate.tick();
    await first;

    expect(torrent.added.map((add) => add.infoHash)).toEqual(['aaa', 'ccc']);
    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: true }]);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'downloading',
      selectedInfoHash: 'ccc',
    });
  });

  it('keeps the torrent when the user picks the one already being tried', async () => {
    const gate = gated();
    const item = searchingItem();
    const first = downloads.startDownload(item.id);
    await flush();

    library.update(item.id, { selectedManual: true });
    const second = downloads.startDownload(item.id);
    await flush();
    torrent.setFiles('aaa', [MOVIE_FILE]);
    await gate.tick();
    await Promise.all([first, second]);

    expect(torrent.deleted).toEqual([]);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'downloading',
      selectedInfoHash: 'aaa',
      selectedManual: true,
    });
  });

  it('ends on the last choice when the user goes back and forth', async () => {
    const gate = gated();
    const item = searchingItem({ selectedManual: true });
    const runs = [downloads.startDownload(item.id)];
    await flush();
    for (const hash of ['ccc', 'aaa']) {
      library.update(item.id, { selectedInfoHash: hash });
      runs.push(downloads.startDownload(item.id));
      await flush();
    }
    // Asking for the same release again is not another run.
    await downloads.startDownload(item.id);
    torrent.setFiles('aaa', [MOVIE_FILE]);
    torrent.setFiles('ccc', [MOVIE_FILE]);
    await gate.tick();
    await Promise.all(runs);

    expect(torrent.added.map((add) => add.infoHash)).toEqual([
      'aaa',
      'ccc',
      'aaa',
    ]);
    // It had a file list: it stays, stopped, until the movie is ready.
    expect(torrent.deleted).toEqual([]);
    expect(torrent.stopped).toContain('ccc');
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'downloading',
      selectedInfoHash: 'aaa',
    });
  });

  it('starts again a movie that left the library mid-download', async () => {
    const item = searchingItem({ selectedManual: true });
    torrent.setFiles('aaa', [MOVIE_FILE]);
    await downloads.startDownload(item.id);
    expect(library.get(item.id)?.mediaState).toBe('downloading');

    // Archived while downloading, then requested again with the same release.
    library.update(item.id, { mediaState: 'searching' });
    await downloads.startDownload(item.id);

    expect(torrent.added.map((add) => add.infoHash)).toEqual(['aaa', 'aaa']);
    expect(library.get(item.id)?.mediaState).toBe('downloading');
  });

  it('stops waiting when the movie is removed', async () => {
    const gate = gated();
    const item = searchingItem({ selectedManual: true });
    const run = downloads.startDownload(item.id);
    await flush();

    library.delete(item.id);
    await gate.tick();
    await run;

    expect(torrent.deleted).toEqual([{ hashes: ['aaa'], deleteFiles: true }]);
    expect(library.get(item.id)).toBeNull();
  });

  it('survives qBittorrent being down while it waits', async () => {
    const item = searchingItem({ selectedManual: true });
    torrent.setFiles('aaa', [MOVIE_FILE]);
    vi.spyOn(torrent, 'files').mockRejectedValueOnce(new QbtError('down', 0));

    await downloads.startDownload(item.id);

    expect(library.get(item.id)?.mediaState).toBe('downloading');
  });

  it('resumes the wait after a restart, and only for a chosen release', async () => {
    const chosen = searchingItem({ selectedManual: true });
    const automatic = library.create({ tmdbId: 604, title: 'Other' });
    library.update(automatic.id, {
      mediaState: 'searching',
      selectedInfoHash: 'ddd',
    });
    torrent.setFiles('aaa', [MOVIE_FILE]);

    await downloads.pollDownloads();
    await flush();

    expect(torrent.added.map((add) => add.infoHash)).toEqual(['aaa']);
    expect(library.get(chosen.id)?.mediaState).toBe('downloading');
    expect(library.get(automatic.id)?.mediaState).toBe('searching');
  });

  it('ends a chosen upgrade without swapping in another release', async () => {
    const item = upgradingItem({ upgradeManual: true });
    indexer.results = [candidate('The.Matrix.1999.2160p.WEB-DL.H.265-X', 'eee')];

    await downloads.startUpgrade(item.id);

    expect(torrent.added.map((add) => add.infoHash)).toEqual(['bbb']);
    expect(library.get(item.id)).toMatchObject({
      mediaState: 'ready',
      upgradeState: null,
      upgradeManual: false,
      selectedInfoHash: 'aaa',
    });
    expect(messages(item.id)).toEqual([
      'Torrent added (chosen release)',
      'Waiting for metadata',
      'Upgrade stalled: no metadata after 2 s',
    ]);
  });
});

describe('progress that survives a lost connection', () => {
  const saved = (id: number) => {
    const item = library.get(id) as LibraryItem;
    return {
      hash: item.partialInfoHash,
      title: item.partialTitle,
      fraction: item.partialFraction,
      downloaded: item.partialDownloadedBytes,
      total: item.partialTotalBytes,
    };
  };
  const at = (fraction: number, state = 'downloading') => ({
    state,
    progress: fraction,
    completed: Math.round(fraction * 4 * GB),
    size: 4 * GB,
  });
  const messages = (id: number) => itemEvents.list(id).map((e) => e.message);

  it('keeps the measurement when the download gives up', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', at(0.5, 'stalledDL'));

    await downloads.pollDownloads();
    clock += 600_000;
    await downloads.pollDownloads();

    expect(library.get(item.id)?.mediaState).toBe('stalled');
    expect(saved(item.id)).toEqual({
      hash: 'aaa',
      title: 'The.Matrix.1999.1080p.WEB-DL.H.264-GRP',
      fraction: 0.5,
      downloaded: 2 * GB,
      total: 4 * GB,
    });
  });

  it('keeps the most complete release when a worse one stalls later', async () => {
    const item = searchingItem({
      mediaState: 'downloading',
      partialInfoHash: 'zzz',
      partialTitle: 'Best',
      partialFraction: 0.9,
      partialDownloadedBytes: 9,
      partialTotalBytes: 10,
    });
    torrent.setInfos('aaa', at(0.1, 'stalledDL'));

    await downloads.pollDownloads();

    expect(saved(item.id)).toMatchObject({ hash: 'zzz', fraction: 0.9 });
  });

  it('records the entry of the kept partial data', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', {
      ...at(0.5, 'stalledDL'),
      content_path: `${SAVE_PATH}/Folder.X`,
    });

    await downloads.pollDownloads();

    expect(library.get(item.id)?.keptEntries).toBe('["Folder.X"]');
  });

  it.each(['', SAVE_PATH, '/elsewhere/Folder.X'])(
    'records the file entries for content_path "%s"',
    async (contentPath) => {
      const item = searchingItem({ mediaState: 'downloading' });
      torrent.setInfos('aaa', {
        ...at(0.5, 'stalledDL'),
        content_path: contentPath,
      });
      torrent.setFiles('aaa', [MOVIE_FILE]);

      await downloads.pollDownloads();

      expect(library.get(item.id)?.partialFraction).toBe(0.5);
      expect(library.get(item.id)?.keptEntries).toBe(
        JSON.stringify([MOVIE_FILE.name]),
      );
    },
  );

  it('reports the hashes of live sessions until they end', async () => {
    searchingItem({ mediaState: 'downloading' });
    torrent.setInfos('aaa', at(0.5), at(1, 'uploading'));

    await downloads.pollDownloads();
    expect(downloads.sessionHashes()).toContain('aaa');
    await downloads.pollDownloads();
    expect(downloads.sessionHashes()).toEqual([]);
  });

  it('forgets the partial download once one completes', async () => {
    const item = searchingItem({
      mediaState: 'downloading',
      partialInfoHash: 'aaa',
      partialFraction: 0.9,
      keptEntries: '["Old"]',
    });
    torrent.setInfos('aaa', at(1, 'uploading'));

    await downloads.pollDownloads();
    // The cleanup reads them once the item is ready.
    expect(library.get(item.id)?.keptEntries).toBe('["Old"]');

    expect(library.get(item.id)?.mediaState).toBe('importing');
    expect(saved(item.id)).toEqual({
      hash: null,
      title: null,
      fraction: null,
      downloaded: null,
      total: null,
    });
  });

  it('gives a stalled torrent the stall timeout, counted from the last data', async () => {
    const item = searchingItem({ mediaState: 'downloading' });
    torrent.setInfos(
      'aaa',
      at(0.5, 'stalledDL'),
      at(0.6, 'stalledDL'),
      at(0.6, 'stalledDL'),
      at(0.6, 'stalledDL'),
    );

    await downloads.pollDownloads();
    clock += 400_000;
    await downloads.pollDownloads();
    clock += 400_000;
    await downloads.pollDownloads();
    expect(library.get(item.id)?.mediaState).toBe('downloading');
    expect(torrent.deleted).toEqual([]);

    clock += 200_000;
    await downloads.pollDownloads();
    expect(library.get(item.id)?.mediaState).toBe('stalled');
  });

  it.each(['checkingDL', 'checkingResumeData'])(
    'never takes %s progress for downloaded data',
    async (state) => {
      const item = searchingItem({ mediaState: 'downloading' });
      torrent.setInfos('aaa', at(0.5, state), at(1, state), at(0.8));

      await downloads.pollDownloads();
      await downloads.pollDownloads();
      expect(library.get(item.id)?.mediaState).toBe('downloading');
      expect(downloads.progressFor(item.id)).toBeNull();
      expect(messages(item.id)).toEqual([
        'Checking the files already on disk',
      ]);

      await downloads.pollDownloads();
      expect(downloads.progressFor(item.id)?.fraction).toBe(0.8);
      expect(messages(item.id)).toEqual([
        'Checking the files already on disk',
        'Download progress: 75%',
      ]);
    },
  );
});
