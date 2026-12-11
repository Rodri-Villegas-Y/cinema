/**
 * Download orchestration — the media state machine driver.
 *
 * T6 leaves an item in `searching` with the selected release stored on it.
 * This service resolves that release into something qBittorrent can actually
 * download (the indexer's magnet, preferably: a bare-hash magnet has no
 * trackers and never finds peers), adds it, inspects the payload before
 * downloading anything, starts safe releases and then polls progress until
 * the item is `importing` (T8 hardlinks and rescans).
 *
 * Unsafe releases and stalls fall back to the next best candidate, bounded to
 * `maxAttempts` per session; the dead torrent is removed from qBittorrent so
 * the retry does not collide with it. Nothing here starts a timer: `index.ts`
 * calls `startPoller`, tests call `startDownload` / `pollDownloads` directly.
 *
 * S8 adds a second **run** on top of the same machinery: "look for a better
 * version" downloads a strictly better release into the item's `upgrade_*`
 * fields while the media fields keep pointing at the playable file, and falls
 * back only to candidates that are still better than what the item has. A run
 * is therefore either the media download (T7) or the upgrade (S8); both share
 * the attempt/stall/safety code below and never touch each other's state.
 */

import {
  IndexerError,
  pickAutoRelease,
  searchQueryFor,
  type Indexer,
  type IndexerCandidate,
  type IndexerQuery,
} from './indexer.js';
import type { LibraryItem, LibraryStore, MediaState } from './library.js';
import {
  isQualityProfile,
  qualityLabel,
  type QualityProfile,
} from './quality.js';
import { parseRelease } from './release.js';
import { classifyFiles, type TorrentFile } from './safety.js';
import { QbtError, type QbtTorrentInfo, type TorrentClient } from './torrent.js';
import type { Tmdb } from './tmdb.js';
import { pickUpgrade, sameInfoHash } from './upgrade.js';
import type { Events } from './events.js';

const CATEGORY = 'movies';
const DEFAULT_MAX_ATTEMPTS = 3;
/** Metadata should arrive quickly; a magnet stuck in metaDL is dead. */
const DEFAULT_METADATA_TIMEOUT_MS = 180_000;
const DEFAULT_METADATA_POLL_MS = 2_000;
const DEFAULT_STALL_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Trackers appended to a last-resort hash-only magnet.
 *
 * A magnet built from nothing but `xt=urn:btih:<hash>` has no trackers at
 * all: qBittorrent then relies only on DHT/PeX/LSD, which live testing
 * against qBittorrent 5.x + YTS never managed to connect (0 real trackers,
 * `seeds 0 / num_complete 4`). These are long-lived public trackers; the
 * indexer's own magnet is always preferred over this list.
 */
export const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
];

const TORRENT_CONTENT_TYPE = 'application/x-bittorrent';

/**
 * qBittorrent states that mean the payload is fully downloaded.
 * qBittorrent 5.x renamed the paused states (`pausedUP` → `stoppedUP`) and
 * adds the queued/forced/checking variants on top.
 */
const COMPLETE_STATES = new Set([
  'uploading',
  'stalledUP',
  'stoppedUP',
  'queuedUP',
  'forcedUP',
  'checkingUP',
  'completed',
]);

export interface DownloadEvent {
  type: 'item.progress';
  itemId: number;
  progress: number;
  state: string;
  [key: string]: unknown;
}

export type Broadcast = (event: DownloadEvent) => void;

/**
 * Latest download measurement of one item (S2).
 *
 * It lives **in memory only**: it is ephemeral polling data (a restart
 * re-polls qBittorrent within seconds), no screen reads it once the download
 * ends, and writing it to SQLite every poll tick would mean one write per
 * item every 5 s for a value that is never historical. `GET
 * /api/library/items` joins it into the item payload so the progress bar does
 * not depend on the WebSocket channel.
 */
export interface ItemProgress {
  /** 0..1. */
  fraction: number;
  downloadedBytes: number;
  /** 0 when qBittorrent does not know the size yet (still fetching metadata). */
  totalBytes: number;
  /** Seconds; `null` while qBittorrent has no estimate. */
  etaSeconds: number | null;
}

/** qBittorrent reports "infinite" eta as this many seconds. */
const QBT_INFINITE_ETA = 8_640_000;

/** Subset of `fetch` needed to resolve a Prowlarr proxy url. */
export type DownloadsFetch = (
  url: string,
  init?: { redirect?: 'follow' | 'error' | 'manual' },
) => Promise<Response>;

/**
 * What to hand qBittorrent: a magnet/url, or a `.torrent` file body when the
 * indexer's proxy answered with the torrent itself.
 */
export interface ResolvedSource {
  source?: string;
  file?: { name: string; data: Uint8Array };
}

export interface DownloadsOptions {
  library: LibraryStore;
  indexer: Indexer;
  torrent: TorrentClient;
  /** Where qBittorrent saves torrents (its container path, e.g. /downloads). */
  savePath: string;
  /** Backend's view of the same torrent directory (`LIBRARY_DIR/torrents`). */
  downloadDir: string;
  /** WebSocket hub sink; progress is only emitted when provided. */
  broadcast?: Broadcast;
  /**
   * Injectable for tests. Used only to resolve an indexer proxy url into the
   * real magnet or `.torrent` body: qBittorrent never sees that url, because
   * a Prowlarr download link is not reachable from its container.
   */
  fetch?: DownloadsFetch;
  preferH264?: boolean;
  maxAttempts?: number;
  metadataTimeoutMs?: number;
  metadataPollMs?: number;
  stallTimeoutMs?: number;
  /** Injectable clock/sleep so metadata and stall timeouts are deterministic. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * T1/S1 + L6: the TMDB client the fallback chain needs to search the same
   * title variants the request did (`searchQueryFor`). Without it the retry
   * searches the item's stored facts only (the localized title), which is what
   * it always did — the id terms cover the indexers that answer them.
   */
  tmdb?: Pick<Tmdb, 'movieDetails' | 'englishTitle'>;
  /** Non-fatal failures (a broadcast or a delete that did not work). */
  onError?: (error: unknown) => void;
  /** Per-item activity log (T17); absent → nothing is recorded. */
  events?: Events;
}

/** How a media download run was started. */
export interface StartDownloadOptions {
  /**
   * Started by the automatic retry of stalled downloads (S6): the run logs
   * its outcome, not every torrent it adds on the way, so an hourly retry
   * does not push the item's history out of its 500-event log.
   */
  automatic?: boolean;
}

export interface Downloads {
  /**
   * Run the download of an item in `searching`. A second start for an item
   * that already has a live run is ignored (S5).
   */
  startDownload(itemId: number, options?: StartDownloadOptions): Promise<void>;
  pollDownloads(): Promise<void>;
  /** Latest measurement of a downloading item, `null` when there is none. */
  progressFor(itemId: number): ItemProgress | null;
  /**
   * S8: start the better-version download the library route already picked a
   * release for. It writes only the item's `upgrade_*` fields, so the media
   * state stays `ready` and the current file stays playable.
   */
  startUpgrade(itemId: number): Promise<void>;
  /**
   * Drives the upgrade downloads and recovers a run a restart left in
   * `searching` (its torrent is dropped and the item stays playable).
   */
  pollUpgrades(): Promise<void>;
  /** Latest measurement of an upgrading item, `null` when there is none. */
  upgradeProgressFor(itemId: number): ItemProgress | null;
}

type Failure = 'unsafe' | 'metadata_timeout' | 'stalled';

interface Session {
  attempts: number;
  tried: Set<string>;
  hash: string | null;
  /** When progress was last at 0, for the stall timeout. */
  zeroSince: number | null;
  failure: Failure | null;
  /** Progress percentages already logged (25/50/75, T17). */
  milestones: Set<number>;
  /** Whether "waiting in qBittorrent's queue" was already logged. */
  queued: boolean;
  /** An automatic retry: skip the per-attempt chatter in the item log. */
  quiet: boolean;
}

/**
 * Which pair of item fields a run advances: the media download (T7) or the
 * better-version download (S8). Every difference between them is in this
 * file's `storedSelection` / `mark*` helpers.
 */
type RunKind = 'media' | 'upgrade';

/** Download percentages logged once per session, as the log milestones (T17). */
const PROGRESS_MILESTONES = [25, 50, 75];

interface CandidateRef {
  key: string;
  infoHash: string | null;
  title: string;
  /** The indexer's magnet proxy url (or a real magnet). */
  magnetUrl: string | null;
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
  const params = [`xt=urn:btih:${infoHash}`];
  const name = title.trim();
  if (name) params.push(`dn=${encodeURIComponent(name)}`);
  for (const tracker of PUBLIC_TRACKERS) {
    params.push(`tr=${encodeURIComponent(tracker)}`);
  }
  return `magnet:?${params.join('&')}`;
}

function candidateKey(candidate: IndexerCandidate): string {
  return candidate.infoHash ?? candidate.title;
}

/** Machine-readable reason stored on an item whose download failed. */
function errorCode(error: unknown): string {
  if (error instanceof QbtError) {
    // Only transport/auth/server failures make qBittorrent "unavailable".
    // A 4xx (e.g. 409 duplicate, 400 malformed) is our own request.
    if (
      error.status === 0 ||
      error.status === 401 ||
      error.status === 403 ||
      error.status >= 500
    ) {
      return 'qbt_unavailable';
    }
    return 'download_failed';
  }
  if (error instanceof IndexerError) return 'indexer_unavailable';
  return 'download_failed';
}

/** A `.torrent` file name qBittorrent accepts for the given release. */
function torrentFileName(title: string): string {
  const base = title.replace(/[/\\:*?"<>|]+/g, ' ').trim() || 'release';
  return `${base}.torrent`;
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
  const doFetch: DownloadsFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const onError = options.onError;
  const events = options.events;

  /** Live sessions by run (attempt budget, tried hashes, stall clock). */
  const sessionsByRun: Record<RunKind, Map<string, Session>> = {
    media: new Map(),
    upgrade: new Map(),
  };

  /** Latest measurement per item, read by the library route (S2, S8). */
  const progressByRun: Record<RunKind, Map<number, ItemProgress>> = {
    media: new Map(),
    upgrade: new Map(),
  };

  function runKey(kind: RunKind, itemId: number): string {
    return `${kind}:${itemId}`;
  }

  function sessionsOf(kind: RunKind): Map<string, Session> {
    return sessionsByRun[kind];
  }

  function runProgress(kind: RunKind): Map<number, ItemProgress> {
    return progressByRun[kind];
  }

  /** A download that ended (or restarted) must not keep a stale bar (S2). */
  function clearProgress(kind: RunKind, itemId: number): void {
    runProgress(kind).delete(itemId);
  }

  /** qBittorrent's measurement, normalised for the UI. */
  function measure(fraction: number, info: QbtTorrentInfo): ItemProgress {
    const totalBytes =
      info.size > 0 ? info.size : info.completed + info.amount_left;
    // `completed` is the honest number; an older/queued torrent may report 0
    // while progress already moved, so the fraction is the fallback.
    const downloadedBytes =
      info.completed > 0
        ? info.completed
        : Math.round(fraction * totalBytes);
    const etaSeconds =
      info.eta > 0 && info.eta < QBT_INFINITE_ETA
        ? Math.round(info.eta)
        : null;
    return { fraction, downloadedBytes, totalBytes, etaSeconds };
  }

  function report(error: unknown): void {
    onError?.(error);
  }

  function profileOf(item: LibraryItem): QualityProfile {
    return isQualityProfile(item.qualityProfile) ? item.qualityProfile : 'auto';
  }

  /** The release the run already holds (T6 stored it for media, S8 for S8). */
  function storedSelection(
    kind: RunKind,
    item: LibraryItem,
  ): {
    infoHash: string | null;
    title: string | null;
    magnetUrl: string | null;
    quality: string | null;
  } {
    return kind === 'upgrade'
      ? {
          infoHash: item.upgradeInfoHash,
          title: item.upgradeTitle,
          magnetUrl: item.upgradeMagnetUrl,
          quality: item.upgradeQuality,
        }
      : {
          infoHash: item.selectedInfoHash,
          title: item.selectedTitle,
          magnetUrl: item.selectedMagnetUrl,
          quality: item.selectedQuality,
        };
  }

  function hashOf(kind: RunKind, item: LibraryItem): string | null {
    return kind === 'upgrade' ? item.upgradeInfoHash : item.selectedInfoHash;
  }

  /** Items this run is responsible for right now. */
  function runningItems(kind: RunKind): LibraryItem[] {
    return library
      .list()
      .filter((item) =>
        kind === 'upgrade'
          ? item.upgradeState === 'downloading'
          : item.mediaState === 'downloading',
      );
  }

  function ensureSession(kind: RunKind, item: LibraryItem): Session {
    const key = runKey(kind, item.id);
    const existing = sessionsOf(kind).get(key);
    if (existing) return existing;
    const hash = hashOf(kind, item);
    const session: Session = {
      // A downloading item already spent the attempt that added it.
      attempts: hash ? 1 : 0,
      tried: new Set(hash ? [hash] : []),
      hash,
      zeroSince: null,
      failure: null,
      milestones: new Set(),
      queued: false,
      quiet: false,
    };
    sessionsOf(kind).set(key, session);
    return session;
  }

  /**
   * The upgrade run writes only the `upgrade_*` fields; `markIdle` clears them
   * again, whatever went wrong. The media state and the playable file are
   * never touched by an upgrade failure.
   */
  function idleUpgradeFields() {
    return {
      upgradeState: null,
      upgradeTitle: null,
      upgradeInfoHash: null,
      upgradeMagnetUrl: null,
      upgradeQuality: null,
      upgradeDownloadPath: null,
    } as const;
  }

  function markDownloading(
    kind: RunKind,
    itemId: number,
    ref: CandidateRef,
    hash: string,
  ): void {
    if (kind === 'upgrade') {
      library.update(itemId, {
        upgradeState: 'downloading',
        upgradeTitle: ref.title,
        upgradeInfoHash: hash,
        upgradeMagnetUrl: ref.magnetUrl,
        upgradeQuality: ref.quality,
      });
      return;
    }
    library.update(itemId, {
      mediaState: 'downloading',
      selectedTitle: ref.title,
      selectedInfoHash: hash,
      selectedMagnetUrl: ref.magnetUrl,
      selectedQuality: ref.quality,
      error: null,
    });
  }

  function markSearching(kind: RunKind, itemId: number): void {
    if (kind === 'upgrade') {
      library.update(itemId, { upgradeState: 'searching' });
      return;
    }
    library.update(itemId, { mediaState: 'searching' });
  }

  function markImporting(
    kind: RunKind,
    itemId: number,
    downloadPath: string | null,
  ): void {
    if (kind === 'upgrade') {
      library.update(itemId, {
        upgradeState: 'importing',
        upgradeDownloadPath: downloadPath,
      });
      return;
    }
    library.update(itemId, { mediaState: 'importing', downloadPath, error: null });
  }

  function markTerminal(
    kind: RunKind,
    itemId: number,
    failure: Failure | null,
    reason?: string,
  ): void {
    if (kind === 'upgrade') {
      // Nothing about the item changes except that it is not upgrading: the
      // file on disk is untouched and stays playable.
      library.update(itemId, idleUpgradeFields());
      return;
    }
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
  }

  /** Wording that must say what actually failed: media download or upgrade. */
  function say(kind: RunKind, media: string, upgrade: string): string {
    return kind === 'upgrade' ? upgrade : media;
  }

  function terminal(
    kind: RunKind,
    itemId: number,
    failure: Failure | null,
    reason?: string,
  ): void {
    markTerminal(kind, itemId, failure, reason);
    sessionsOf(kind).delete(runKey(kind, itemId));
    clearProgress(kind, itemId);

    // T17: the terminal line says what the state alone cannot. A run that
    // only rejected releases already logged each rejection.
    const seconds = Math.round(metadataTimeoutMs / 1000);
    if (failure === 'metadata_timeout') {
      events?.add(
        itemId,
        'download',
        say(
          kind,
          `Download stalled: no metadata after ${seconds} s`,
          `Upgrade stalled: no metadata after ${seconds} s`,
        ),
        'error',
      );
    } else if (failure === 'stalled') {
      events?.add(
        itemId,
        'download',
        say(
          kind,
          'Download stalled: no release left to try',
          'Upgrade stalled: no release left to try',
        ),
        'error',
      );
    } else if (!failure) {
      events?.add(
        itemId,
        'download',
        say(kind, 'No release found', 'Upgrade failed: no better release'),
        'warn',
      );
    }
  }

  /**
   * What the retry searches: the same terms the request used (L6), so a
   * fallback reaches the text-only indexers again. TMDB is cached and a
   * failure there only means the query falls back to the stored facts.
   */
  async function retryQuery(item: LibraryItem): Promise<IndexerQuery> {
    const tmdb = options.tmdb;
    if (tmdb) {
      try {
        const movie = await tmdb.movieDetails(item.tmdbId);
        return await searchQueryFor(tmdb, item.tmdbId, movie);
      } catch {
        // Fall through to the item's own facts.
      }
    }
    return {
      tmdbId: item.tmdbId,
      imdbId: item.imdbId ?? undefined,
      year: item.year ?? undefined,
      title: item.title,
    };
  }

  async function nextCandidate(
    kind: RunKind,
    item: LibraryItem,
    session: Session,
  ): Promise<CandidateRef | null> {
    const stored = storedSelection(kind, item);
    // The first attempt is the release the route already selected (T6 for the
    // media download, the upgrade search for S8).
    if (
      session.attempts === 0 &&
      stored.infoHash &&
      !session.tried.has(stored.infoHash)
    ) {
      const title = stored.title ?? item.title;
      return {
        key: stored.infoHash,
        infoHash: stored.infoHash,
        title,
        magnetUrl: stored.magnetUrl,
        downloadUrl: null,
        quality: stored.quality ?? qualityLabel(parseRelease(title)),
      };
    }

    const candidates = await indexer.search(await retryQuery(item));
    const fresh = candidates.filter(
      (candidate) => !session.tried.has(candidateKey(candidate)),
    );
    const profile = profileOf(item);
    // An upgrade fallback must still be strictly better than the file the
    // item plays today (S8); a media retry takes the best of everything.
    // Both prefer the releases an id term found (L6).
    const picked =
      kind === 'upgrade'
        ? pickUpgrade(fresh, item, profile, { preferH264 })
        : pickAutoRelease(fresh, profile, { preferH264 });
    if (!picked) return null;
    return {
      key: candidateKey(picked),
      infoHash: picked.infoHash,
      title: picked.title,
      magnetUrl: picked.magnetUrl,
      downloadUrl: picked.downloadUrl,
      quality: qualityLabel(picked.release),
    };
  }

  /**
   * Resolve an indexer proxy url into something qBittorrent can use.
   *
   * Prowlarr answers `/download?link=...` with a redirect to the real magnet
   * (the only copy that keeps the swarm's trackers) or with the `.torrent`
   * body itself. qBittorrent cannot reach that url (it lives on another
   * container internal port, with an api key), so the backend resolves it.
   */
  async function fetchVia(
    url: string,
    title: string,
  ): Promise<ResolvedSource | null> {
    let res: Response;
    try {
      res = await doFetch(url, { redirect: 'manual' });
    } catch (error) {
      report(error);
      return null;
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || !location.startsWith('magnet:')) return null;
      return { source: location };
    }
    if (!res.ok) return null;

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const data = new Uint8Array(await res.arrayBuffer());
    const head = new TextDecoder().decode(data.subarray(0, 3));
    if (contentType.includes(TORRENT_CONTENT_TYPE) || head === 'd8:') {
      return { file: { name: torrentFileName(title), data } };
    }
    return null;
  }

  /**
   * Best source for a candidate, in order: its magnet, the indexer proxy url
   * (resolved here), then a hash magnet with public trackers.
   */
  async function resolveSource(
    candidate: CandidateRef,
  ): Promise<ResolvedSource | null> {
    const urls: string[] = [];
    for (const url of [candidate.magnetUrl, candidate.downloadUrl]) {
      const value = url?.trim();
      if (value && !urls.includes(value)) urls.push(value);
    }

    for (const url of urls) {
      if (url.startsWith('magnet:')) return { source: url };
      const resolved = await fetchVia(url, candidate.title);
      if (resolved) return resolved;
    }

    if (candidate.infoHash) {
      return { source: magnetFor(candidate.infoHash, candidate.title) };
    }
    // No hash and nothing resolvable: the last chance is the url itself.
    return urls.length > 0 ? { source: urls[0] } : null;
  }

  /**
   * Remove a torrent before trying the next candidate. `deleteFiles` is
   * decided by the caller: an unsafe payload or a timed-out metadata fetch
   * has nothing worth keeping, a stalled download keeps its partial data.
   */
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

  async function runAttempts(
    kind: RunKind,
    itemId: number,
    session: Session,
  ): Promise<void> {
    const item = library.get(itemId);
    if (!item) return;

    let failure = session.failure;
    let reason: string | undefined;
    // An automatic retry (S6) keeps only the lines that matter: the attempt
    // chatter would add ~12 lines per retry to a 500-event log. A rejected
    // release is always logged (the terminal line relies on it).
    const chatter = (
      message: string,
      level: 'info' | 'warn' = 'info',
    ): void => {
      if (!session.quiet) events?.add(itemId, 'download', message, level);
    };

    while (session.attempts < maxAttempts) {
      const candidate = await nextCandidate(kind, item, session);
      if (!candidate) {
        terminal(kind, itemId, failure, reason);
        return;
      }

      session.attempts += 1;
      session.tried.add(candidate.key);
      chatter(`Torrent added (attempt ${session.attempts} of ${maxAttempts})`);
      const resolved = await resolveSource(candidate);
      if (!resolved) {
        // Nothing downloadable (no magnet, no hash, no url): next candidate.
        failure = 'unsafe';
        reason = 'no-video';
        events?.add(itemId, 'download', 'Release rejected: no-video', 'warn');
        continue;
      }

      const hash = await torrent.addTorrent({
        source: resolved.source,
        file: resolved.file,
        infoHash: candidate.infoHash ?? undefined,
        paused: false,
        savePath: options.savePath,
        category: CATEGORY,
      });
      session.hash = hash;

      // qBittorrent queues torrents beyond `max_active_downloads` (3 by
      // default) and a queued magnet never fetches its metadata, so without
      // this the wait below times out for no reason (T18, L48).
      await torrent.forceStart(hash, true);

      chatter('Waiting for metadata');
      const metadata = await waitForMetadata(hash);
      if (!metadata) {
        failure = 'metadata_timeout';
        chatter(
          `No peers answered in ${Math.round(metadataTimeoutMs / 1000)} s, ` +
            'trying the next release',
          'warn',
        );
        await removeTorrent(hash, true);
        continue;
      }
      chatter(`Metadata received: ${metadata.files.length} files`);

      // Pause before inspecting: the file list is now known and no file data
      // should download before the safety check has passed.
      await torrent.stop(hash);

      const verdict = classifyFiles(metadata.files);
      if (!verdict.ok) {
        failure = 'unsafe';
        reason = verdict.reason;
        events?.add(
          itemId,
          'download',
          `Release rejected: ${verdict.reason}`,
          'warn',
        );
        await removeTorrent(hash, true);
        continue;
      }

      // Hand the torrent back to qBittorrent's queue: forced starts bypass the
      // download limit, which is only wanted while the file list is fetched.
      await torrent.forceStart(hash, false);
      await torrent.start(hash);
      session.hash = hash;
      session.failure = null;
      session.zeroSince = now();
      markDownloading(kind, itemId, candidate, hash);
      events?.add(
        itemId,
        'download',
        say(kind, 'Download started', 'Upgrade download started'),
      );
      return;
    }

    terminal(kind, itemId, failure, reason);
  }

  async function stall(
    kind: RunKind,
    item: LibraryItem,
    session: Session,
    fraction: number,
    reason: string,
  ): Promise<void> {
    const hash = session.hash ?? hashOf(kind, item);
    if (hash) await removeTorrent(hash, fraction <= 0);
    session.hash = null;
    session.failure = 'stalled';
    session.zeroSince = null;
    clearProgress(kind, item.id);
    events?.add(
      item.id,
      'download',
      say(
        kind,
        `Download stalled: ${reason}`,
        `Upgrade stalled: ${reason}`,
      ),
      'warn',
    );
    markSearching(kind, item.id);
    try {
      await runAttempts(kind, item.id, session);
    } catch (error) {
      sessionsOf(kind).delete(runKey(kind, item.id));
      if (kind === 'upgrade') {
        // The playable file and its torrent stay exactly as they were.
        library.update(item.id, idleUpgradeFields());
        events?.add(
          item.id,
          'download',
          `Upgrade failed: ${errorCode(error)}`,
          'error',
        );
        throw error;
      }
      library.update(item.id, {
        mediaState: 'failed',
        error: errorCode(error),
      });
      throw error;
    }
  }

  async function startDownload(
    itemId: number,
    startOptions: StartDownloadOptions = {},
  ): Promise<void> {
    const item = library.get(itemId);
    if (!item || item.mediaState !== 'searching') return;
    // S5: one live run per item. A click on Download during an automatic
    // retry (or the reverse) must not start a second, interleaved run.
    if (sessionsOf('media').has(runKey('media', itemId))) return;

    // A new attempt starts from zero: the previous bar is history (S2).
    clearProgress('media', itemId);
    const session: Session = {
      attempts: 0,
      tried: new Set(),
      hash: null,
      zeroSince: null,
      failure: null,
      milestones: new Set(),
      queued: false,
      quiet: startOptions.automatic === true,
    };
    sessionsOf('media').set(runKey('media', itemId), session);

    try {
      await runAttempts('media', itemId, session);
    } catch (error) {
      sessionsOf('media').delete(runKey('media', itemId));
      clearProgress('media', itemId);
      library.update(itemId, {
        mediaState: 'failed',
        error: errorCode(error),
      });
      throw error;
    }
  }

  /**
   * S8: the library route picked a strictly better release and stored it on
   * the item. From here the flow is the media one with another set of fields.
   */
  async function startUpgrade(itemId: number): Promise<void> {
    const item = library.get(itemId);
    if (!item) return;
    if (item.mediaState !== 'ready' || item.upgradeState !== 'searching') {
      return;
    }

    clearProgress('upgrade', itemId);
    const session: Session = {
      attempts: 0,
      tried: new Set(),
      hash: null,
      zeroSince: null,
      failure: null,
      milestones: new Set(),
      queued: false,
      quiet: false,
    };
    sessionsOf('upgrade').set(runKey('upgrade', itemId), session);

    try {
      await runAttempts('upgrade', itemId, session);
    } catch (error) {
      sessionsOf('upgrade').delete(runKey('upgrade', itemId));
      clearProgress('upgrade', itemId);
      library.update(itemId, idleUpgradeFields());
      events?.add(
        itemId,
        'download',
        `Upgrade failed: ${errorCode(error)}`,
        'error',
      );
      throw error;
    }
  }

  /**
   * S8 recovery: a `searching` upgrade is legitimate only while this process
   * is still starting it (the route stores the state, then resolves the
   * torrent and waits for its metadata, which lasts up to the metadata
   * timeout). Without a live session the run is a leftover of a restart or of
   * a start that never completed — nothing polls it again, and the route can
   * only answer `upgrade_in_progress` while it is set.
   *
   * The cheap, safe side is taken: drop the half-added upgrade torrent (never
   * the one the item plays) and clear the run. The playable file, its torrent
   * and the item stay exactly as they were, and "Look for a better version"
   * works again; resuming instead would have to reconcile whatever the dead
   * process left in qBittorrent.
   */
  async function recoverStaleUpgrades(): Promise<void> {
    const stale = library
      .list()
      .filter(
        (item) =>
          item.upgradeState === 'searching' &&
          !sessionsOf('upgrade').has(runKey('upgrade', item.id)),
      );
    for (const item of stale) {
      const hash = item.upgradeInfoHash;
      // A release that is never imported has nothing worth keeping; the hash
      // the item plays is not ours to delete even if a row says so.
      if (hash && !sameInfoHash(hash, item.selectedInfoHash)) {
        await removeTorrent(hash, true);
      }
      library.update(item.id, idleUpgradeFields());
      clearProgress('upgrade', item.id);
      events?.add(
        item.id,
        'download',
        'Upgrade abandoned: the better version never started',
        'warn',
      );
    }
  }

  /** The poll loop of one run; media and upgrade share it completely. */
  async function pollRun(kind: RunKind): Promise<void> {
    const items = runningItems(kind);
    if (items.length === 0) return;

    const hashes = items
      .map((item) => hashOf(kind, item))
      .filter((hash): hash is string => Boolean(hash));
    if (hashes.length === 0) return;

    const infos = await torrent.info(hashes);
    const byHash = new Map(
      infos.map((info) => [info.hash.toLowerCase(), info]),
    );

    for (const item of items) {
      const hash = hashOf(kind, item);
      if (!hash) continue;
      const info = byHash.get(hash.toLowerCase());
      if (!info) continue;

      const fraction = Math.max(0, Math.min(1, info.progress));
      broadcast?.({
        type: 'item.progress',
        itemId: item.id,
        progress: fraction,
        state: info.state,
      });
      // The same measurement, kept readable over REST so a 5 s poll of the
      // library is enough to draw the bar (S2).
      runProgress(kind).set(item.id, measure(fraction, info));

      if (fraction >= 1 || COMPLETE_STATES.has(info.state)) {
        const qbtPath = info.content_path || info.save_path || null;
        markImporting(
          kind,
          item.id,
          qbtPath
            ? toBackendPath(qbtPath, options.savePath, options.downloadDir)
            : null,
        );
        events?.add(
          item.id,
          'download',
          say(kind, 'Download complete', 'Upgrade download complete'),
        );
        sessionsOf(kind).delete(runKey(kind, item.id));
        clearProgress(kind, item.id);
        continue;
      }

      const session = ensureSession(kind, item);

      // T17: a milestone is logged once per session, so a long download
      // reads as steady progress instead of five seconds of silence.
      const percent = Math.floor(fraction * 100);
      for (const milestone of PROGRESS_MILESTONES) {
        if (percent < milestone || session.milestones.has(milestone)) continue;
        session.milestones.add(milestone);
        events?.add(
          item.id,
          'download',
          say(
            kind,
            `Download progress: ${milestone}%`,
            `Upgrade progress: ${milestone}%`,
          ),
        );
      }

      // Waiting in qBittorrent's queue is not a stall: no bytes can flow yet.
      if (info.state === 'queuedDL') {
        session.zeroSince = null;
        if (!session.queued) {
          session.queued = true;
          events?.add(item.id, 'download', "Waiting in qBittorrent's queue");
        }
        continue;
      }

      if (info.state === 'stalledDL') {
        await stall(kind, item, session, fraction, 'no peers sending data');
        continue;
      }

      if (fraction <= 0) {
        if (session.zeroSince === null) session.zeroSince = now();
        else if (now() - session.zeroSince >= stallTimeoutMs) {
          await stall(
            kind,
            item,
            session,
            fraction,
            `no data received in ${Math.round(stallTimeoutMs / 1000)} s`,
          );
          continue;
        }
      } else {
        session.zeroSince = null;
      }
    }
  }

  return {
    startDownload,
    pollDownloads: () => pollRun('media'),
    progressFor: (itemId) => runProgress('media').get(itemId) ?? null,
    startUpgrade,
    pollUpgrades: async () => {
      await recoverStaleUpgrades();
      await pollRun('upgrade');
    },
    upgradeProgressFor: (itemId) =>
      runProgress('upgrade').get(itemId) ?? null,
  };
}
