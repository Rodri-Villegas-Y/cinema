/**
 * Torrent retention — what happens to a torrent once its media is imported
 * (T15a, decision L29).
 *
 * After T8 an item is `ready` and its video lives at `item.filePath`
 * (`/library/media/...`) as a hardlink of (or, on a filesystem that cannot
 * hardlink, a copy of) the file qBittorrent seeds from `/library/torrents/…`.
 * qBittorrent has no seeding limits, so with no VPN the user's IP stays in the
 * swarm for as long as the torrent exists. This sweep is the way out:
 *
 * - `keep`  — seed forever (the behaviour before this task).
 * - `ratio` — seed until `TORRENT_SEED_RATIO` OR `TORRENT_SEED_MAX_HOURS`
 *   (0 = no time cap: a swarm with no leechers never reaches a ratio).
 * - `remove` — purge as soon as the item is `ready`.
 *
 * Purging is `torrent.delete(hash, deleteFiles: true)`: it removes the torrent
 * and its `torrents/` name, while the `media/` name keeps the data. It frees
 * no disk space — it only stops sharing.
 *
 * Safety rules (every one of them must hold, otherwise the item is skipped
 * with a reason and a warning, and the sweep continues):
 * a. the torrent must be 100 % finished (`progress >= 1`);
 * b. the media file must exist, be a regular file and be non-empty;
 * c. the resolved media path must NOT be inside (or equal to) the item's
 *    resolved `downloadPath` — that misconfiguration would delete the media;
 * e. a failing `delete` never aborts the sweep;
 * f. a dry run performs every check and logs `would purge …` but deletes
 *    nothing.
 *
 * Nothing here starts a timer: `index.ts` calls `startPoller`, tests call
 * `sweep()` directly.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { LibraryItem, LibraryStore } from './library.js';
import type { QbtTorrentInfo, TorrentClient } from './torrent.js';

/** `keep` | `ratio` | `remove`, mirroring `TORRENT_AFTER_IMPORT`. */
export type RetentionMode = 'keep' | 'ratio' | 'remove';

export const RETENTION_SKIP_REASONS = [
  /** qBittorrent no longer knows the hash (already purged, or removed). */
  'torrent-gone',
  /** qBittorrent could not be asked at all. */
  'torrent-unavailable',
  /** Safety rule a: not 100 % finished. */
  'not-finished',
  /** Safety rule b: the media file is gone, a directory or empty. */
  'media-missing',
  'media-not-regular',
  'media-empty',
  /** Safety rule c: the media path is inside the download path. */
  'media-inside-download',
  /** Ratio mode, both thresholds still ahead: normal, not a warning. */
  'seeding-threshold-not-reached',
  /** Safety rule f: dry run, nothing was deleted. */
  'dry-run',
  /** Safety rule e: `torrent.delete` failed. */
  'delete-failed',
] as const;

export type RetentionSkipReason = (typeof RETENTION_SKIP_REASONS)[number];

export interface RetentionSkip {
  itemId: number;
  reason: RetentionSkipReason;
}

export interface RetentionPurge {
  itemId: number;
  title: string;
  infoHash: string;
  /** uploaded/downloaded at decision time. */
  ratio: number;
  /** `seeding_time` in hours. */
  seedingHours: number;
}

export interface RetentionReport {
  /** Torrents actually removed from qBittorrent (empty in a dry run). */
  purged: RetentionPurge[];
  skipped: RetentionSkip[];
  dryRun: boolean;
}

/** What the caller logs after a purge decision (dry run included). */
export interface PurgeEvent extends RetentionPurge {
  mode: RetentionMode;
  dryRun: boolean;
  /** Decision time, from the injected clock. */
  at: number;
}

export interface FileStat {
  isFile: boolean;
  size: number;
}

/** Injectable for tests; `null` = the path does not exist. */
export type StatFile = (target: string) => FileStat | null;

export interface RetentionOptions {
  library: LibraryStore;
  torrent: TorrentClient;
  mode: RetentionMode;
  seedRatio: number;
  /** 0 = no time cap. */
  maxHours: number;
  dryRun: boolean;
  /** Injectable clock (default `Date.now`). */
  now?: () => number;
  /** Injectable for tests (default `fs.statSync`). */
  statFile?: StatFile;
  /** One call per purge decision: index.ts logs the line from it. */
  onPurge?: (event: PurgeEvent) => void;
  /** A skipped item worth telling the user about (never a normal keep). */
  onWarning?: (message: string) => void;
}

export interface Retention {
  sweep(): Promise<RetentionReport>;
}

function defaultStatFile(target: string): FileStat | null {
  try {
    const stat = fs.statSync(target);
    return { isFile: stat.isFile(), size: stat.size };
  } catch {
    return null;
  }
}

/**
 * `true` when `child` is `parent` itself or lives below it. Both sides are
 * resolved first, so `..`, a trailing separator or a relative path cannot
 * sneak past safety rule c.
 */
export function isInsideOrEqual(child: string, parent: string): boolean {
  const target = path.resolve(child);
  const root = path.resolve(parent);
  if (target === root) return true;
  const relative = path.relative(root, target);
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  );
}

export function createRetention(options: RetentionOptions): Retention {
  const { library, torrent, mode, seedRatio, maxHours, dryRun } = options;
  const now = options.now ?? Date.now;
  const statFile = options.statFile ?? defaultStatFile;

  function warn(message: string): void {
    options.onWarning?.(message);
  }

  function reasonOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  async function sweep(): Promise<RetentionReport> {
    const report: RetentionReport = { purged: [], skipped: [], dryRun };
    // `keep`: today's behaviour, and not even an API call.
    if (mode === 'keep') return report;

    // Oldest first, so the report and the log lines are deterministic.
    const candidates = library
      .list({ includeArchived: true })
      .filter(
        (item) =>
          item.mediaState === 'ready' &&
          Boolean(item.selectedInfoHash) &&
          Boolean(item.filePath),
      )
      .sort((a, b) => a.id - b.id);
    if (candidates.length === 0) return report;

    const skip = (item: LibraryItem, reason: RetentionSkipReason): void => {
      report.skipped.push({ itemId: item.id, reason });
    };

    let infos: QbtTorrentInfo[];
    try {
      infos = await torrent.info(
        candidates.map((item) => item.selectedInfoHash as string),
      );
    } catch (error) {
      // An unreachable qBittorrent is a skipped sweep, never a crash: the
      // poller retries in a minute and nothing may be deleted meanwhile.
      warn(`cannot ask qBittorrent (${reasonOf(error)}); nothing purged`);
      for (const item of candidates) skip(item, 'torrent-unavailable');
      return report;
    }

    const byHash = new Map(
      infos.map((info) => [info.hash.toLowerCase(), info]),
    );

    for (const item of candidates) {
      const hash = item.selectedInfoHash as string;
      const filePath = item.filePath as string;

      const info = byHash.get(hash.toLowerCase());
      if (!info) {
        // Already purged by an earlier sweep, or removed by hand: the second
        // sweep of an item is a no-op (idempotency).
        skip(item, 'torrent-gone');
        continue;
      }

      // Safety rule a: an unfinished torrent has no verified media to keep.
      if (!(info.progress >= 1)) {
        skip(item, 'not-finished');
        warn(
          `item ${item.id} "${item.title}" skipped (not-finished): ` +
            `torrent ${hash} is at ${(info.progress * 100).toFixed(1)} %`,
        );
        continue;
      }

      // Safety rule b: only a real, non-empty file may survive the purge.
      const stat = statFile(filePath);
      if (!stat) {
        skip(item, 'media-missing');
        warn(
          `item ${item.id} "${item.title}" skipped (media-missing): ` +
            `${filePath} does not exist`,
        );
        continue;
      }
      if (!stat.isFile) {
        skip(item, 'media-not-regular');
        warn(
          `item ${item.id} "${item.title}" skipped (media-not-regular): ` +
            `${filePath} is not a regular file`,
        );
        continue;
      }
      if (stat.size <= 0) {
        skip(item, 'media-empty');
        warn(
          `item ${item.id} "${item.title}" skipped (media-empty): ` +
            `${filePath} is empty`,
        );
        continue;
      }

      // Safety rule c: the media must live outside the download tree.
      if (item.downloadPath && isInsideOrEqual(filePath, item.downloadPath)) {
        skip(item, 'media-inside-download');
        warn(
          `item ${item.id} "${item.title}" skipped (media-inside-download): ` +
            `${filePath} is inside ${item.downloadPath}, purging would ` +
            'delete the media',
        );
        continue;
      }

      const ratio = info.ratio;
      const seedingHours = (info.seeding_time || 0) / 3600;
      if (
        mode === 'ratio' &&
        !(ratio >= seedRatio || (maxHours > 0 && seedingHours >= maxHours))
      ) {
        // Normal for a young torrent: no warning, no log line.
        skip(item, 'seeding-threshold-not-reached');
        continue;
      }

      const event: PurgeEvent = {
        itemId: item.id,
        title: item.title,
        infoHash: hash,
        ratio,
        seedingHours,
        mode,
        dryRun,
        at: now(),
      };

      // Safety rule f: every check ran, nothing is deleted.
      if (dryRun) {
        skip(item, 'dry-run');
        options.onPurge?.(event);
        continue;
      }

      try {
        await torrent.delete(hash, true);
      } catch (error) {
        // Safety rule e: one failing delete never aborts the sweep.
        skip(item, 'delete-failed');
        warn(
          `item ${item.id} "${item.title}" skipped (delete-failed): ` +
            reasonOf(error),
        );
        continue;
      }

      report.purged.push({
        itemId: item.id,
        title: item.title,
        infoHash: hash,
        ratio,
        seedingHours,
      });
      options.onPurge?.(event);
    }

    return report;
  }

  return { sweep };
}
