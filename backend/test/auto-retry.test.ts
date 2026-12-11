import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createLibrary, type LibraryItem, type LibraryStore } from '../src/library.js';
import type { MediaState } from '../src/library.js';
import { createEvents, type Events } from '../src/events.js';
import { createAutoRetry } from '../src/auto-retry.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = 1_700_000_000_000;

let db: Database.Database;
let library: LibraryStore;
let events: Events;
let clock: number;
let started: { itemId: number; automatic: boolean | undefined }[];
let hasSpace: boolean;
let failStartFor: Set<number>;

function build(overrides: { intervalMs?: number; maxAgeMs?: number } = {}) {
  return createAutoRetry({
    library,
    events,
    downloads: {
      startDownload: async (itemId, options) => {
        started.push({ itemId, automatic: options?.automatic });
        if (failStartFor.has(itemId)) throw new Error('boom');
      },
    },
    storage: { hasFreeSpace: async () => hasSpace },
    intervalMs: overrides.intervalMs ?? HOUR,
    maxAgeMs: overrides.maxAgeMs ?? 7 * DAY,
    now: () => clock,
  });
}

let nextTmdb = 1;
function item(state: MediaState, error: string | null = null): LibraryItem {
  const created = library.create({
    tmdbId: nextTmdb++,
    title: `Movie ${nextTmdb}`,
    year: 2000,
  });
  return library.update(created.id, {
    mediaState: state,
    error,
    selectedInfoHash: 'aaa',
  }) as LibraryItem;
}

function messages(itemId: number): string[] {
  return events.list(itemId).map((event) => event.message);
}

beforeEach(() => {
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  clock = T0;
  events = createEvents({ db, now: () => clock });
  started = [];
  hasSpace = true;
  failStartFor = new Set();
  nextTmdb = 1;
});

afterEach(() => {
  db.close();
});

describe('auto-retry sweep: scheduling (S1)', () => {
  it('schedules a stalled item one interval ahead and does not start it yet', async () => {
    const stalled = item('stalled', 'stalled');
    const retry = build();

    await retry.sweep();

    const stored = library.get(stalled.id) as LibraryItem;
    expect(stored.mediaState).toBe('stalled');
    expect(stored.mediaRetryAt).toBe(T0 + HOUR);
    expect(stored.mediaRetrySince).toBe(T0);
    expect(started).toEqual([]);
  });

  it('does nothing before the retry time', async () => {
    const stalled = item('stalled', 'stalled');
    const retry = build();
    await retry.sweep();

    clock = T0 + HOUR - 1;
    await retry.sweep();

    expect(started).toEqual([]);
    expect(library.get(stalled.id)?.mediaState).toBe('stalled');
  });

  it('retries once due: searching, error cleared, one quiet start, one log line', async () => {
    const stalled = item('stalled', 'metadata_timeout');
    const retry = build();
    await retry.sweep();

    clock = T0 + HOUR;
    await retry.sweep();

    const stored = library.get(stalled.id) as LibraryItem;
    expect(stored.mediaState).toBe('searching');
    expect(stored.error).toBeNull();
    // The next retry is scheduled when this run ends stalled again, so a
    // long run does not make the following retry due immediately.
    expect(stored.mediaRetryAt).toBeNull();
    expect(stored.mediaRetrySince).toBe(T0);
    expect(started).toEqual([{ itemId: stalled.id, automatic: true }]);
    expect(messages(stalled.id)).toEqual([
      'Automatic retry (was stalled: metadata_timeout)',
    ]);
  });

  it('schedules the next retry one interval after the run ended stalled again', async () => {
    const stalled = item('stalled', 'stalled');
    const retry = build();
    await retry.sweep();
    clock = T0 + HOUR;
    await retry.sweep();
    // The run ends stalled again 12 minutes later.
    clock = T0 + HOUR + 12 * 60_000;
    library.update(stalled.id, { mediaState: 'stalled', error: 'stalled' });

    await retry.sweep();

    const stored = library.get(stalled.id) as LibraryItem;
    expect(stored.mediaRetryAt).toBe(clock + HOUR);
    expect(stored.mediaRetrySince).toBe(T0);
    expect(started).toHaveLength(1);
  });

  it('does not start the same item twice while its retry runs', async () => {
    const stalled = item('stalled', 'stalled');
    const retry = build();
    await retry.sweep();
    clock = T0 + HOUR;
    await retry.sweep();

    clock = T0 + 5 * HOUR; // still `searching`: the run has not ended
    await retry.sweep();

    expect(started).toHaveLength(1);
    expect(library.get(stalled.id)?.mediaState).toBe('searching');
  });
});

describe('auto-retry sweep: which items (S2)', () => {
  it.each(['stalled', 'no-torrent-found', 'failed'] as const)(
    'retries a %s item',
    async (state) => {
      const target = item(state, state === 'failed' ? 'qbt_unavailable' : null);
      const retry = build();
      await retry.sweep();
      clock = T0 + HOUR;

      await retry.sweep();

      expect(started).toEqual([{ itemId: target.id, automatic: true }]);
      expect(library.get(target.id)?.mediaState).toBe('searching');
    },
  );

  it.each([
    'requested',
    'searching',
    'downloading',
    'importing',
    'ready',
    'rejected',
  ] as const)('never touches a %s item', async (state) => {
    const other = item(state);
    const retry = build();

    await retry.sweep();
    clock = T0 + 10 * DAY;
    await retry.sweep();

    const stored = library.get(other.id) as LibraryItem;
    expect(stored.mediaState).toBe(state);
    expect(stored.mediaRetryAt).toBeNull();
    expect(stored.mediaRetrySince).toBeNull();
    expect(started).toEqual([]);
    expect(messages(other.id)).toEqual([]);
  });

  it('skips archived items', async () => {
    const stalled = item('stalled', 'stalled');
    library.update(stalled.id, { archivedAt: T0 });
    const retry = build();

    await retry.sweep();
    clock = T0 + 2 * HOUR;
    await retry.sweep();

    expect(started).toEqual([]);
  });

  it('clears the retry window of an item that became ready or importing (S7)', async () => {
    const ready = item('ready');
    const importing = item('importing');
    library.update(ready.id, { mediaRetryAt: T0, mediaRetrySince: T0 - DAY });
    library.update(importing.id, { mediaRetryAt: T0, mediaRetrySince: T0 - DAY });
    const retry = build();

    await retry.sweep();

    for (const id of [ready.id, importing.id]) {
      const stored = library.get(id) as LibraryItem;
      expect(stored.mediaRetryAt).toBeNull();
      expect(stored.mediaRetrySince).toBeNull();
    }
  });
});

describe('auto-retry sweep: cap (S3)', () => {
  it('stops after the cap, logs it once and leaves the item as it is', async () => {
    const stalled = item('stalled', 'stalled');
    library.update(stalled.id, {
      mediaRetryAt: T0,
      mediaRetrySince: T0 - 7 * DAY,
    });
    const retry = build();

    await retry.sweep();
    await retry.sweep();
    clock = T0 + 3 * HOUR;
    await retry.sweep();

    const stored = library.get(stalled.id) as LibraryItem;
    expect(stored.mediaState).toBe('stalled');
    expect(stored.mediaRetryAt).toBeNull();
    expect(started).toEqual([]);
    expect(messages(stalled.id)).toEqual([
      'Automatic retries stopped after 7 days: retry it by hand',
    ]);
  });

  it('never schedules an item whose window is already over the cap', async () => {
    const stalled = item('stalled', 'stalled');
    library.update(stalled.id, { mediaRetrySince: T0 - 8 * DAY });
    const retry = build();

    await retry.sweep();

    expect(library.get(stalled.id)?.mediaRetryAt).toBeNull();
    expect(started).toEqual([]);
  });

  it('keeps retrying forever when the cap is 0', async () => {
    const stalled = item('stalled', 'stalled');
    library.update(stalled.id, {
      mediaRetryAt: T0,
      mediaRetrySince: T0 - 400 * DAY,
    });
    const retry = build({ maxAgeMs: 0 });

    await retry.sweep();

    expect(started).toEqual([{ itemId: stalled.id, automatic: true }]);
  });
});

describe('auto-retry sweep: switches and guards', () => {
  it('does nothing at all when the interval is 0 (feature off)', async () => {
    const stalled = item('stalled', 'stalled');
    library.update(stalled.id, { mediaRetryAt: T0, mediaRetrySince: T0 });
    const retry = build({ intervalMs: 0 });

    await retry.sweep();

    const stored = library.get(stalled.id) as LibraryItem;
    expect(stored.mediaState).toBe('stalled');
    expect(stored.mediaRetryAt).toBe(T0);
    expect(started).toEqual([]);
  });

  it('waits while the volume is below the free-space minimum, then retries', async () => {
    const stalled = item('stalled', 'stalled');
    library.update(stalled.id, { mediaRetryAt: T0, mediaRetrySince: T0 });
    hasSpace = false;
    const retry = build();

    await retry.sweep();
    expect(started).toEqual([]);
    expect(library.get(stalled.id)?.mediaState).toBe('stalled');
    expect(library.get(stalled.id)?.mediaRetryAt).toBe(T0);

    hasSpace = true;
    clock = T0 + 60_000;
    await retry.sweep();
    expect(started).toEqual([{ itemId: stalled.id, automatic: true }]);
  });

  it('keeps sweeping the other items when one start fails', async () => {
    const first = item('stalled', 'stalled');
    const second = item('failed', 'qbt_unavailable');
    for (const it of [first, second]) {
      library.update(it.id, { mediaRetryAt: T0, mediaRetrySince: T0 });
    }
    failStartFor.add(first.id);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const retry = build();

    await retry.sweep();
    await Promise.resolve();

    expect(started.map((s) => s.itemId).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    spy.mockRestore();
  });
});
