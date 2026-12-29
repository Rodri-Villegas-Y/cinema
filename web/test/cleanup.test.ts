import { afterEach, describe, it, expect, vi } from 'vitest';
import { ApiError, api, type OrphanReport } from '../src/lib/api';
import {
  cleanActionLabel,
  cleanErrorMessage,
  cleanResultMessage,
  cleanSummary,
  defaultCleanupSelection,
  selectedNames,
  toggleSelected,
  unresolvedWarning,
} from '../src/lib/cleanup';

const GIB = 1024 ** 3;

function report(overrides: Partial<OrphanReport> = {}): OrphanReport {
  return {
    orphans: [
      { name: 'Big', bytes: 3 * GIB, active: true },
      { name: 'Small', bytes: GIB, active: false },
    ],
    reclaimableBytes: 2 * GIB,
    unresolvedPartials: [],
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cleanup api (S4)', () => {
  function stub(body: unknown) {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status: 200 });
    });
    return calls;
  }

  it('reads the preview without the browser cache', async () => {
    const calls = stub(report());
    await expect(api.orphans()).resolves.toEqual(report());
    expect(calls[0].url).toBe('/api/storage/orphans');
    expect(calls[0].init?.cache).toBe('no-store');
  });

  it('posts exactly the listed names', async () => {
    const calls = stub({ deleted: ['Big'], failed: [], freedBytes: 1 });
    await api.cleanOrphans(['Big']);
    expect(calls[0].url).toBe('/api/storage/orphans/clean');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.body).toBe('{"names":["Big"]}');
  });
});

describe('cleanup dialog texts (S7)', () => {
  it('selects everything except what is still active', () => {
    const selected = defaultCleanupSelection(report());
    expect(selectedNames(report(), selected)).toEqual(['Small']);
  });

  it('selects nothing while kept partial data could not be located', () => {
    const unsure = { ...report(), unresolvedPartials: ['Film'] };
    expect(defaultCleanupSelection(unsure)).toEqual(new Set());
  });

  it('toggles an entry and keeps the list order', () => {
    const start = defaultCleanupSelection(report());
    const both = toggleSelected(start, 'Big');
    expect(selectedNames(report(), both)).toEqual(['Big', 'Small']);
    expect(selectedNames(report(), toggleSelected(both, 'Small'))).toEqual([
      'Big',
    ]);
    expect(selectedNames(report(), start)).toEqual(['Small']);
  });

  it('never posts a name that is not listed', () => {
    expect(selectedNames(report(), new Set(['Gone', 'Big']))).toEqual(['Big']);
  });

  it('totals the selection, and what is freed only for the whole list', () => {
    expect(cleanSummary(report(), new Set(['Small']))).toBe(
      '1 of 2 selected · 1.0 GB',
    );
    expect(cleanSummary(report(), new Set())).toBe('0 of 2 selected · 0 B');
    expect(cleanSummary(report(), new Set(['Big', 'Small']))).toBe(
      '2 of 2 selected · 4.0 GB · frees 2.0 GB',
    );
  });

  it('labels the confirm button with the selected count', () => {
    expect(cleanActionLabel(0)).toBe('Delete 0 entries');
    expect(cleanActionLabel(1)).toBe('Delete 1 entry');
    expect(cleanActionLabel(2)).toBe('Delete 2 entries');
  });

  it('warns about partial data that could not be located', () => {
    expect(unresolvedWarning([])).toBeNull();
    expect(unresolvedWarning(['Up', 'Heat'])).toBe(
      'The partial download of “Up”, “Heat” could not be located. ' +
        'Check the list: deleting its folder means starting over.',
    );
  });

  it('reports the freed size and what failed', () => {
    expect(
      cleanResultMessage({
        deleted: ['a'],
        failed: [],
        freedBytes: GIB,
      }),
    ).toBe('Deleted 1 entry, freed 1.0 GB.');
    expect(
      cleanResultMessage({
        deleted: [],
        failed: ['b', 'c'],
        freedBytes: 0,
      }),
    ).toBe('Deleted 0 entries, freed 0 B. Not deleted: b, c.');
  });

  it('says nothing was deleted only for a failed clean', () => {
    const unavailable = new ApiError(503, 'unavailable');
    expect(cleanErrorMessage(unavailable, 'clean')).toBe(
      'qBittorrent or the library could not be read, so nothing was deleted.',
    );
    expect(cleanErrorMessage(unavailable, 'load')).toBe(
      'qBittorrent or the library could not be read. Try again later.',
    );
    expect(
      cleanErrorMessage(new ApiError(500, 'internal'), 'clean'),
    ).toBeNull();
  });
});
