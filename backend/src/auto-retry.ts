/**
 * Automatic retry of downloads that gave up (odd/tasks/stalled-auto-retry.md).
 *
 * A movie ends `stalled`, `no-torrent-found` or `failed` when nobody seeded
 * it, the seeder was offline, or qBittorrent / the indexer were down. Seeders
 * are often online only at certain hours, so, like a torrent client that
 * keeps a dead torrent until it comes alive, the backend tries again by
 * itself: every `intervalMs` after the item gave up, until it downloads or
 * `maxAgeMs` has passed since the first scheduled retry.
 *
 * Scheduling is lazy: the sweep stamps `media_retry_at` the first time it
 * sees a retryable item, so none of the code that ends a run has to know
 * about retries. A retry is "set `searching`, start the download": the
 * download service already tries the release stored on the item first, then
 * falls back like a manual download. `media_retry_at` is cleared when a retry
 * starts and re-stamped once it ends in a retryable state, so the wait is
 * always one interval after the last attempt finished, however long it ran.
 *
 * Nothing here starts a timer: `index.ts` runs `sweep` with `startPoller`.
 */

import type { Events } from './events.js';
import type { LibraryItem, LibraryStore, MediaState } from './library.js';
import type { StartDownloadOptions } from './downloads.js';

/** States whose download gave up for a reason that can go away (S2). */
const RETRYABLE: ReadonlySet<MediaState> = new Set([
  'stalled',
  'no-torrent-found',
  'failed',
]);

/** States that mean the download worked: the retry window is over (S7). */
const DONE: ReadonlySet<MediaState> = new Set(['importing', 'ready']);

const DAY_MS = 24 * 60 * 60 * 1000;

export interface AutoRetryOptions {
  library: LibraryStore;
  downloads: {
    startDownload(itemId: number, options?: StartDownloadOptions): Promise<void>;
  };
  events?: Events;
  /** Retries wait while the library volume is below the free-space minimum. */
  storage?: { hasFreeSpace(): Promise<boolean> };
  /** Wait between retries; 0 or less turns the feature off. */
  intervalMs: number;
  /** Give up this long after the first scheduled retry; 0 = never. */
  maxAgeMs: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** Non-fatal failures (a start that threw). */
  onError?: (error: unknown) => void;
}

export interface AutoRetry {
  /** One pass over the library; safe to call on an interval. */
  sweep(): Promise<void>;
}

export function createAutoRetry(options: AutoRetryOptions): AutoRetry {
  const { library, downloads, events, storage, intervalMs, maxAgeMs } = options;
  const now = options.now ?? Date.now;
  const onError =
    options.onError ??
    ((error: unknown) => console.error('automatic retry failed to start', error));

  function overCap(item: LibraryItem, at: number): boolean {
    return (
      maxAgeMs > 0 &&
      item.mediaRetrySince !== null &&
      at - item.mediaRetrySince >= maxAgeMs
    );
  }

  function describe(item: LibraryItem): string {
    return item.error ? `${item.mediaState}: ${item.error}` : item.mediaState;
  }

  async function sweep(): Promise<void> {
    if (intervalMs <= 0) return;

    let spaceChecked = false;
    let space = true;

    for (const item of library.list()) {
      const at = now();

      if (DONE.has(item.mediaState)) {
        if (item.mediaRetryAt !== null || item.mediaRetrySince !== null) {
          library.update(item.id, { mediaRetryAt: null, mediaRetrySince: null });
        }
        continue;
      }
      if (!RETRYABLE.has(item.mediaState)) continue;

      // Not scheduled yet: this is the first time the sweep sees the item
      // gave up (or a retry just ended). Wait one interval from now.
      if (item.mediaRetryAt === null) {
        if (overCap(item, at)) continue;
        library.update(item.id, {
          mediaRetryAt: at + intervalMs,
          mediaRetrySince: item.mediaRetrySince ?? at,
        });
        continue;
      }
      if (item.mediaRetryAt > at) continue;

      if (overCap(item, at)) {
        library.update(item.id, { mediaRetryAt: null });
        events?.add(
          item.id,
          'download',
          `Automatic retries stopped after ${Math.round(maxAgeMs / DAY_MS)} ` +
            'days: retry it by hand',
          'warn',
        );
        continue;
      }

      if (!spaceChecked) {
        space = storage ? await storage.hasFreeSpace() : true;
        spaceChecked = true;
      }
      if (!space) continue;

      // The state write is the claim: an item in `searching` is not
      // retryable, so the next sweep leaves it alone.
      library.update(item.id, {
        mediaState: 'searching',
        error: null,
        mediaRetryAt: null,
      });
      events?.add(
        item.id,
        'download',
        `Automatic retry (was ${describe(item)})`,
      );
      // Fire-and-forget: a run lasts minutes and must not hold the sweep.
      void downloads
        .startDownload(item.id, { automatic: true })
        .catch(onError);
    }
  }

  return { sweep };
}
