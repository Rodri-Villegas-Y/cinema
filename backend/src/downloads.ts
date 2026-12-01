/**
 * Download orchestration — the media state machine driver.
 *
 * T6 leaves an item in `searching` with the selected release stored on it.
 * This service adds that magnet to qBittorrent paused, inspects the payload
 * before downloading anything, starts safe releases and then polls progress
 * until the item is `importing` (T8 hardlinks and rescans).
 *
 * Unsafe releases and stalls fall back to the next best candidate, bounded to
 * `maxAttempts` per session. Nothing here starts a timer: `index.ts` calls
 * `startPoller`, tests call `startDownload` / `pollDownloads` directly.
 */

import {
  IndexerError,
  type Indexer,
  type IndexerCandidate,
} from './indexer.js';
import type { LibraryItem, LibraryStore, MediaState } from './library.js';
import {
  isQualityProfile,
  pickRelease,
  qualityLabel,
  type QualityProfile,
} from './quality.js';
import { parseRelease } from './release.js';
import { classifyFiles, type TorrentFile } from './safety.js';
import { QbtError, type TorrentClient } from './torrent.js';

const CATEGORY = 'movies';
const DEFAULT_MAX_ATTEMPTS = 3;
/** Metadata should arrive quickly; a magnet stuck in metaDL is dead. */
const DEFAULT_METADATA_TIMEOUT_MS = 60_000;
const DEFAULT_METADATA_POLL_MS = 2_000;
const DEFAULT_STALL_TIMEOUT_MS = 10 * 60 * 1000;

/** qBittorrent states that mean the payload is fully downloaded. */
const COMPLETE_STATES = new Set(['uploading', 'stalledUP', 'completed']);

export interface DownloadEvent {
  type: 'item.progress';
  itemId: number;
  progress: number;
  state: string;
  [key: string]: unknown;
}

export type Broadcast = (event: DownloadEvent) => void;

export interface DownloadsOptions {
  library: LibraryStore;
  indexer: Indexer;
  torrent: TorrentClient;
  /** Where qBittorrent saves torrents (its container path, e.g. /downloads). */
  savePath: string;
  /** Backend's view of the same torrent directory (`DATA_DIR/torrents`). */
  downloadDir: string;
  /** WebSocket hub sink; progress is only emitted when provided. */
  broadcast?: Broadcast;
  preferH264?: boolean;
  maxAttempts?: number;
  metadataTimeoutMs?: number;
  metadataPollMs?: number;
  stallTimeoutMs?: number;
  /** Injectable clock/sleep so metadata and stall timeouts are deterministic. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Non-fatal failures (a broadcast or a delete that did not work). */
  onError?: (error: unknown) => void;
}

export interface Downloads {
  startDownload(itemId: number): Promise<void>;
  pollDownloads(): Promise<void>;
}

type Failure = 'unsafe' | 'metadata_timeout' | 'stalled';

interface Session {
  attempts: number;
  tried: Set<string>;
  hash: string | null;
  /** When progress was last at 0, for the stall timeout. */
  zeroSince: number | null;
  failure: Failure | null;
}

interface CandidateRef {
  key: string;
  infoHash: string | null;
  title: string;
  downloadUrl: string | null;
  quality: string | null;
}

/** Map a qBittorrent path (savePath-based) to the backend's view. */
export function toBackendPath(
  qbtPath: string,
  savePath: string,
  downloadDir: string,
): string {
  const root = savePath.replace(/\/+$/, '');
  if (qbtPath === root) return downloadDir;
  if (qbtPath.startsWith(`${root}/`)) {
    return `${downloadDir}/${qbtPath.slice(root.length + 1)}`;
  }
  return qbtPath;
}

function magnetFor(infoHash: string, title: string): string {
  const base = `magnet:?xt=urn:btih:${infoHash}`;
  const name = title.trim();
  return name ? `${base}&dn=${encodeURIComponent(name)}` : base;
}

function candidateKey(candidate: IndexerCandidate): string {
  return candidate.infoHash ?? candidate.title;
}

/** Machine-readable reason stored on an item whose download failed. */
function errorCode(error: unknown): string {
  if (error instanceof QbtError) return 'qbt_unavailable';
  if (error instanceof IndexerError) return 'indexer_unavailable';
  return 'download_failed';
}

/**
 * Poll the download state on an interval. The returned function stops it; a
 * tick never overlaps itself, so a slow qBittorrent cannot pile up requests.
 */
export function startPoller(
  poll: () => Promise<void>,
  intervalMs: number,
  onError?: (error: unknown) => void,
): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void poll()
      .catch((error) => onError?.(error))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

export function createDownloads(options: DownloadsOptions): Downloads {
  const { library, indexer, torrent } = options;
  const broadcast = options.broadcast;
  const preferH264 = options.preferH264 ?? false;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const metadataTimeoutMs =
    options.metadataTimeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS;
  const metadataPollMs = options.metadataPollMs ?? DEFAULT_METADATA_POLL_MS;
  const stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const onError = options.onError;

  /** Live sessions by item id (attempt budget, tried hashes, stall clock). */
  const sessions = new Map<number, Session>();

  function report(error: unknown): void {
    onError?.(error);
  }

  function profileOf(item: LibraryItem): QualityProfile {
    return isQualityProfile(item.qualityProfile) ? item.qualityProfile : 'auto';
  }

  function ensureSession(item: LibraryItem): Session {
    const existing = sessions.get(item.id);
    if (existing) return existing;
    const hash = item.selectedInfoHash;
    const session: Session = {
      // A downloading item already spent the attempt that added it.
      attempts: hash ? 1 : 0,
      tried: new Set(hash ? [hash] : []),
      hash,
      zeroSince: null,
      failure: null,
    };
    sessions.set(item.id, session);
    return session;
  }

  function terminal(
    itemId: number,
    failure: Failure | null,
    reason?: string,
  ): void {
    let state: MediaState;
    let error: string | null;
    switch (failure) {
      case 'unsafe':
        state = 'rejected';
        error = reason ?? 'unsafe';
        break;
      case 'metadata_timeout':
        state = 'stalled';
        error = 'metadata_timeout';
        break;
      case 'stalled':
        state = 'stalled';
        error = 'stalled';
        break;
      default:
        state = 'no-torrent-found';
        error = null;
    }
    library.update(itemId, { mediaState: state, error });
    sessions.delete(itemId);
  }

  async function nextCandidate(
    item: LibraryItem,
    session: Session,
  ): Promise<CandidateRef | null> {
    // The first attempt is the release T6 already selected.
    if (
      session.attempts === 0 &&
      item.selectedInfoHash &&
      !session.tried.has(item.selectedInfoHash)
    ) {
      const title = item.selectedTitle ?? item.title;
      return {
        key: item.selectedInfoHash,
        infoHash: item.selectedInfoHash,
        title,
        downloadUrl: null,
        quality: item.selectedQuality ?? qualityLabel(parseRelease(title)),
      };
    }

    const candidates = await indexer.search({
      tmdbId: item.tmdbId,
      imdbId: item.imdbId ?? undefined,
      title: item.title,
    });
    const fresh = candidates.filter(
      (candidate) => !session.tried.has(candidateKey(candidate)),
    );
    const picked = pickRelease(fresh, profileOf(item), { preferH264 });
    if (!picked) return null;
    return {
      key: candidateKey(picked),
      infoHash: picked.infoHash,
      title: picked.title,
      downloadUrl: picked.downloadUrl,
      quality: qualityLabel(picked.release),
    };
  }

  function sourceFor(candidate: CandidateRef): string | null {
    if (candidate.infoHash) {
      return magnetFor(candidate.infoHash, candidate.title);
    }
    return candidate.downloadUrl;
  }

  async function removeTorrent(
    hash: string,
    deleteFiles: boolean,
  ): Promise<void> {
    try {
      await torrent.delete(hash, deleteFiles);
    } catch (error) {
      // A failed cleanup must not abort the fallback chain.
      report(error);
    }
  }

  /** Poll until metadata exists, the state leaves `metaDL`, or time is up. */
  async function waitForMetadata(
    hash: string,
  ): Promise<{ state: string; files: TorrentFile[] } | null> {
    const deadline = now() + metadataTimeoutMs;
    for (;;) {
      // Metadata is ready when the file list is populated. A paused magnet
      // never exposes its files, so the torrent must be active (unpaused)
      // while this polls.
      const files = await torrent.files(hash);
      if (files.length > 0) {
        const infos = await torrent.info(hash);
        const info = infos.find(
          (entry) => entry.hash.toLowerCase() === hash.toLowerCase(),
        );
        return { state: info?.state ?? 'unknown', files };
      }
      if (now() + metadataPollMs > deadline) return null;
      await sleep(metadataPollMs);
    }
  }

  async function runAttempts(itemId: number, session: Session): Promise<void> {
    const item = library.get(itemId);
    if (!item) return;

    let failure = session.failure;
    let reason: string | undefined;

    while (session.attempts < maxAttempts) {
      const candidate = await nextCandidate(item, session);
      if (!candidate) {
        terminal(itemId, failure, reason);
        return;
      }

      session.attempts += 1;
      session.tried.add(candidate.key);
      const source = sourceFor(candidate);
      if (!source) {
        // Nothing downloadable (no hash and no .torrent URL): next candidate.
        failure = 'unsafe';
        reason = 'no-video';
        continue;
      }

      const hash = await torrent.addTorrent({
        source,
        infoHash: candidate.infoHash ?? undefined,
        paused: false,
        savePath: options.savePath,
        category: CATEGORY,
      });
      session.hash = hash;

      const metadata = await waitForMetadata(hash);
      if (!metadata) {
        failure = 'metadata_timeout';
        await removeTorrent(hash, false);
        continue;
      }

      // Pause before inspecting: the file list is now known and no file data
      // should download before the safety check has passed.
      await torrent.stop(hash);

      const verdict = classifyFiles(metadata.files);
      if (!verdict.ok) {
        failure = 'unsafe';
        reason = verdict.reason;
        await removeTorrent(hash, true);
        continue;
      }

      await torrent.start(hash);
      session.hash = hash;
      session.failure = null;
      session.zeroSince = now();
      library.update(itemId, {
        mediaState: 'downloading',
        selectedTitle: candidate.title,
        selectedInfoHash: hash,
        selectedQuality: candidate.quality,
        error: null,
      });
      return;
    }

    terminal(itemId, failure, reason);
  }

  async function stall(item: LibraryItem, session: Session): Promise<void> {
    const hash = session.hash ?? item.selectedInfoHash;
    if (hash) {
      try {
        await torrent.stop(hash);
      } catch (error) {
        report(error);
      }
    }
    session.failure = 'stalled';
    session.zeroSince = null;
    library.update(item.id, { mediaState: 'searching' });
    try {
      await runAttempts(item.id, session);
    } catch (error) {
      sessions.delete(item.id);
      library.update(item.id, {
        mediaState: 'failed',
        error: errorCode(error),
      });
      throw error;
    }
  }

  async function startDownload(itemId: number): Promise<void> {
    const item = library.get(itemId);
    if (!item || item.mediaState !== 'searching') return;

    const session: Session = {
      attempts: 0,
      tried: new Set(),
      hash: null,
      zeroSince: null,
      failure: null,
    };
    sessions.set(itemId, session);

    try {
      await runAttempts(itemId, session);
    } catch (error) {
      sessions.delete(itemId);
      library.update(itemId, {
        mediaState: 'failed',
        error: errorCode(error),
      });
      throw error;
    }
  }

  async function pollDownloads(): Promise<void> {
    const items = library
      .list()
      .filter((item) => item.mediaState === 'downloading');
    if (items.length === 0) return;

    const hashes = items
      .map((item) => item.selectedInfoHash)
      .filter((hash): hash is string => Boolean(hash));
    if (hashes.length === 0) return;

    const infos = await torrent.info(hashes);
    const byHash = new Map(
      infos.map((info) => [info.hash.toLowerCase(), info]),
    );

    for (const item of items) {
      const hash = item.selectedInfoHash;
      if (!hash) continue;
      const info = byHash.get(hash.toLowerCase());
      if (!info) continue;

      const progress = Math.max(0, Math.min(1, info.progress));
      broadcast?.({
        type: 'item.progress',
        itemId: item.id,
        progress,
        state: info.state,
      });

      if (progress >= 1 || COMPLETE_STATES.has(info.state)) {
        const qbtPath = info.content_path || info.save_path || null;
        library.update(item.id, {
          mediaState: 'importing',
          downloadPath: qbtPath
            ? toBackendPath(qbtPath, options.savePath, options.downloadDir)
            : null,
          error: null,
        });
        sessions.delete(item.id);
        continue;
      }

      const session = ensureSession(item);

      if (info.state === 'stalledDL') {
        await stall(item, session);
        continue;
      }

      if (progress <= 0) {
        if (session.zeroSince === null) session.zeroSince = now();
        else if (now() - session.zeroSince >= stallTimeoutMs) {
          await stall(item, session);
          continue;
        }
      } else {
        session.zeroSince = null;
      }
    }
  }

  return { startDownload, pollDownloads };
}
