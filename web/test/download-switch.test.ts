import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LibraryCard } from '../src/components/LibraryCard';
import { MovieStatus } from '../src/components/MovieStatus';
import { ReleasePicker } from '../src/components/ReleasePicker';
import { describeError } from '../src/components/Status';
import {
  ApiError,
  type DownloadProgress,
  type LibraryItem,
  type ReleaseOption,
} from '../src/lib/api';
import {
  isSelectable,
  releaseRows,
  switchRows,
} from '../src/lib/releases';
import { errorLabel } from '../src/lib/library';
import { readFileSync } from 'node:fs';

// The card's module reads the address bar when it loads.
vi.hoisted(() => {
  vi.stubGlobal('window', {
    location: { pathname: '/', search: '' },
    addEventListener: () => {},
    removeEventListener: () => {},
  });
});

const NAME = 'Hansel.and.Gretel.2007.1080p.BluRay.x264.DTS-WAF';

function progress(extra: Partial<DownloadProgress> = {}): DownloadProgress {
  return {
    fraction: 0.5,
    downloadedBytes: 1024 ** 3,
    totalBytes: 2 * 1024 ** 3,
    etaSeconds: 120,
    ...extra,
  };
}

function item(extra: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 1,
    tmdbId: 603,
    imdbId: null,
    mediaType: 'movie',
    title: 'Hansel & Gretel',
    year: 2007,
    posterPath: null,
    mediaState: 'downloading',
    subtitleState: 'pending',
    qualityProfile: 'auto',
    selectedTitle: NAME,
    selectedInfoHash: 'aaa',
    selectedQuality: null,
    downloadPath: null,
    filePath: null,
    mediaReadyAt: null,
    error: null,
    listIds: [],
    progress: progress(),
    upgrade: null,
    archivedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  };
}

const card = (value: LibraryItem) =>
  renderToStaticMarkup(
    createElement(LibraryCard, { item: value, onDownload: () => {} }),
  );
const detail = (value: LibraryItem) =>
  renderToStaticMarkup(
    createElement(MovieStatus, {
      availability: { status: 'loading' },
      tracked: value,
    }),
  );

describe('release name under the bar (S1)', () => {
  it('shows it on the detail page for a live download, never on a card', () => {
    expect(detail(item())).toContain(`<p class="prog__saved">${NAME}</p>`);
    expect(card(item())).not.toContain(NAME);
    expect(card(item())).toContain('50% · 1.0 of 2.0 GB');
    expect(card(item())).toContain('~2 min left');
  });

  it('keeps the saved-data text on the detail page only', () => {
    const stalled = item({
      mediaState: 'stalled',
      progress: progress({ etaSeconds: null, savedFrom: 'Old.Release' }),
    });
    expect(detail(stalled)).toContain('Downloaded so far from Old.Release');
    expect(detail(stalled)).not.toContain(NAME);
    expect(card(stalled)).not.toContain('Old.Release');
    expect(card(stalled)).toContain('50% · 1.0 of 2.0 GB');
  });

  it('names the better version being downloaded on the detail page', () => {
    const upgrading = item({
      mediaState: 'ready',
      progress: null,
      upgradeTitle: 'Better.Release',
      upgrade: { state: 'downloading', quality: null, progress: progress() },
    });
    expect(detail(upgrading)).toContain('Better.Release');
    expect(card(upgrading)).not.toContain('Better.Release');
  });
});

describe('waiting for peers (S2)', () => {
  it.each([
    ['peers', 'Waiting for peers'],
    ['queued', 'Queued'],
  ] as const)('reads %s on both screens, without time left', (waiting, label) => {
    const value = item({
      progress: progress({ waiting, etaSeconds: null }),
    });
    for (const html of [card(value), detail(value)]) {
      expect(html).toContain(label);
      expect(html).not.toContain('Downloading');
      expect(html).not.toContain('left');
    }
  });

  it('reads Downloading again once data arrives', () => {
    for (const html of [card(item()), detail(item())]) {
      expect(html).toContain('Downloading');
      expect(html).not.toContain('Waiting');
    }
  });
});

describe('switching from the picker (S3)', () => {
  const picker = (switching: boolean) =>
    renderToStaticMarkup(
      createElement(ReleasePicker, {
        tmdbId: 603,
        title: 'Film',
        switching,
        onCancel: () => {},
        onStarted: () => {},
      }),
    );

  it('says that the current download is paused and can be chosen again', () => {
    expect(picker(true)).toContain('The current download is paused');
    expect(picker(true)).toContain('choose it again until the new one is ready');
    expect(picker(true)).toContain('Switch to this release');
    expect(picker(false)).not.toContain('is paused');
  });

  it('marks the release downloading now', () => {
    const release: ReleaseOption = {
      id: 'aaa',
      name: NAME,
      indexer: null,
      resolution: '1080p',
      source: null,
      codec: null,
      bitDepth: null,
      audio: null,
      sizeBytes: 1,
      seeders: 1,
      leechers: 0,
      languages: [],
      recommended: false,
      current: true,
      eligible: true,
      rejectedReason: null,
    };
    expect(switchRows([release])[0]).toMatchObject({
      current: true,
      note: 'This is the release downloading now',
    });
  });

  it('labels a previous release with its percentage', () => {
    const release: ReleaseOption = {
      id: 'aaa',
      name: NAME,
      indexer: null,
      resolution: '1080p',
      source: null,
      codec: null,
      bitDepth: null,
      audio: null,
      sizeBytes: 0,
      seeders: 0,
      leechers: 0,
      languages: [],
      recommended: false,
      current: false,
      eligible: true,
      rejectedReason: null,
      previous: true,
      fraction: 0.988,
    };
    for (const rows of [releaseRows([release]), switchRows([release])]) {
      expect(rows[0]).toMatchObject({
        previous: 'Previous release · 99%',
        // No indexer lists it: there is no size or swarm to show.
        size: '',
        seeders: '',
      });
    }
    expect(isSelectable(releaseRows([release])[0])).toBe(true);
    expect(
      releaseRows([{ ...release, previous: undefined, sizeBytes: 1 }])[0],
    ).toMatchObject({ previous: null, seeders: 'No seeders' });
  });

  it.each([
    [502, 'torrent_pause_failed', 'was not switched'],
    [502, 'torrent_delete_failed', 'nothing changed'],
    [409, 'download_busy', 'Try again'],
    [507, 'insufficient_storage', 'free space'],
  ])('explains %s %s', (status, code, text) => {
    expect(describeError(new ApiError(status, code))).toContain(text);
  });
});

describe('error text on the videoclub paper', () => {
  const css = readFileSync(
    new URL('../src/themes.css', import.meta.url),
    'utf8',
  );

  function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5]
      .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  it.each([
    'dialog',
    'activity',
    'filters',
    'settings__section',
    'settings__form',
  ])('reads at 4.5:1 or more in .%s', (panel) => {
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) =>
      m[1].includes(`[data-theme='videoclub'] .${panel} .notice--error`),
    );
    const color = /color: (#[0-9a-f]{6})/.exec(rule?.[2] ?? '')?.[1] ?? '';
    const videoclub = css.split("\n[data-theme='videoclub'] {")[1];
    const paper = /--panel: (#[0-9a-f]{6})/.exec(videoclub)?.[1] ?? '';
    const [light, dark] = [luminance(paper), luminance(color || paper)].sort(
      (a, b) => b - a,
    );
    expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5);
  });

  it('says why an import could not tell its files', () => {
    expect(errorLabel('files_unknown')).toContain('could not be identified');
  });
});
