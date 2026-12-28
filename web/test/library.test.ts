import { describe, it, expect } from 'vitest';
import type { LibraryItem, MediaState, SubtitleState } from '../src/lib/api';
import {
  canRetrySubtitles,
  etaLabel,
  findLibraryItem,
  formatSize,
  isPlayable,
  itemsOfList,
  libraryToggle,
  mediaBadge,
  mediaStateLabel,
  needsDownload,
  playerBackHref,
  playerTitle,
  upgradeLabel,
  progressLabel,
  progressPercent,
  readyLibraryItem,
  savedLabel,
  subtitleBadge,
  subtitleStateLabel,
  unlistedItems,
} from '../src/lib/library';

function item(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 1,
    tmdbId: 603,
    imdbId: null,
    mediaType: 'movie',
    title: 'The Matrix',
    year: 1999,
    posterPath: null,
    mediaState: 'requested',
    subtitleState: 'pending',
    qualityProfile: 'auto',
    selectedTitle: null,
    selectedInfoHash: null,
    selectedQuality: null,
    downloadPath: null,
    filePath: null,
    mediaReadyAt: null,
    error: null,
    progress: null,
    upgrade: null,
    archivedAt: null,
    listIds: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe('mediaStateLabel', () => {
  it('labels every media state the backend can send', () => {
    const states: MediaState[] = [
      'requested',
      'searching',
      'downloading',
      'importing',
      'ready',
      'no-torrent-found',
      'stalled',
      'rejected',
      'failed',
      'not-downloaded',
    ];
    for (const state of states) {
      expect(mediaStateLabel(state), state).not.toBe('');
    }
    expect(mediaStateLabel('ready')).toBe('Ready');
    expect(mediaStateLabel('no-torrent-found')).toBe('No release found');
    // S6: added to the library without a download.
    expect(mediaStateLabel('not-downloaded')).toBe('Not downloaded');
  });

  it('still shows a state it has no label for', () => {
    expect(mediaStateLabel('unknown-state' as MediaState)).toBe(
      'unknown-state',
    );
  });
});

describe('subtitleStateLabel', () => {
  it('labels the subtitle machine independently of media', () => {
    expect(subtitleStateLabel('pending')).toBe('Subtitles pending');
    expect(subtitleStateLabel('generating')).toBe('Generating subtitles');
    expect(subtitleStateLabel('none')).toBe('No subtitles');
  });
});

describe('isPlayable', () => {
  it('is true only when the media itself is ready', () => {
    expect(isPlayable(item({ mediaState: 'ready' }))).toBe(true);
    expect(isPlayable(item({ mediaState: 'importing' }))).toBe(false);
    expect(isPlayable(item({ mediaState: 'failed' }))).toBe(false);
  });

  it('ignores the subtitle state: subtitles never block playback', () => {
    expect(
      isPlayable(item({ mediaState: 'ready', subtitleState: 'pending' })),
    ).toBe(true);
    expect(
      isPlayable(item({ mediaState: 'ready', subtitleState: 'failed' })),
    ).toBe(true);
  });
});

describe('findLibraryItem', () => {
  it('matches by tmdb id', () => {
    const items = [item({ id: 1, tmdbId: 603 }), item({ id: 2, tmdbId: 496 })];
    expect(findLibraryItem(items, 496)?.id).toBe(2);
    expect(findLibraryItem(items, 12)).toBeNull();
  });
});

describe('readyLibraryItem', () => {
  it('returns the item only when it can be played now', () => {
    const items = [item({ id: 1, tmdbId: 603, mediaState: 'downloading' })];
    expect(readyLibraryItem(items, 603)).toBeNull();
    expect(
      readyLibraryItem([item({ id: 1, tmdbId: 603, mediaState: 'ready' })], 603)
        ?.id,
    ).toBe(1);
  });
});

describe('playerBackHref (S18)', () => {
  it('returns to the detail page of the movie being played', () => {
    const items = [
      item({ id: 7, tmdbId: 496 }),
      item({ id: 9, tmdbId: 603 }),
    ];
    expect(playerBackHref(items, 9)).toBe('/movie/603');
  });

  it('falls back to the library when the item is gone', () => {
    expect(playerBackHref([item({ id: 7, tmdbId: 496 })], 9)).toBe('/library');
    expect(playerBackHref([], 9)).toBe('/library');
  });
});

describe('canRetrySubtitles', () => {
  it('offers another search only after a finished, failed attempt', () => {
    expect(canRetrySubtitles(item({ subtitleState: 'none' }))).toBe(true);
    expect(canRetrySubtitles(item({ subtitleState: 'failed' }))).toBe(true);
  });

  it('stays hidden while a job is queued, running or done', () => {
    const busy: SubtitleState[] = [
      'pending',
      'searching',
      'syncing',
      'translating',
      'generating',
      'ready',
    ];
    for (const state of busy) {
      expect(canRetrySubtitles(item({ subtitleState: state })), state).toBe(
        false,
      );
    }
  });

  it('needs an item in the library', () => {
    expect(canRetrySubtitles(null)).toBe(false);
    expect(canRetrySubtitles(undefined)).toBe(false);
  });
});

describe('mediaBadge (S3)', () => {
  const MEDIA_STATES: MediaState[] = [
    'requested',
    'searching',
    'downloading',
    'importing',
    'ready',
    'no-torrent-found',
    'stalled',
    'rejected',
    'failed',
  ];

  it('describes every media state with a label and an icon', () => {
    for (const state of MEDIA_STATES) {
      const badge = mediaBadge(state);
      expect(badge.kind, state).toBe('media');
      expect(badge.label, state).toBe(mediaStateLabel(state));
      expect(badge.icon, state).not.toBe('');
      expect(badge.tone, state).not.toBe('');
    }
    expect(mediaBadge('ready')).toMatchObject({
      kind: 'media',
      label: 'Ready',
      tone: 'ready',
    });
    expect(mediaBadge('stalled')).toMatchObject({
      label: 'Download stalled',
      tone: 'warn',
    });
    expect(mediaBadge('no-torrent-found')).toMatchObject({
      label: 'No release found',
      tone: 'warn',
    });
    expect(mediaBadge('failed')).toMatchObject({ label: 'Failed', tone: 'error' });
  });

  it('shows a downloading item as busy', () => {
    expect(mediaBadge('downloading').tone).toBe('busy');
  });

  it('still renders a state it has no tone for', () => {
    const badge = mediaBadge('brand-new' as MediaState);
    expect(badge.label).toBe('brand-new');
    expect(badge.tone).toBe('muted');
    expect(badge.icon).not.toBe('');
  });
});

describe('subtitleBadge (S3)', () => {
  const SUBTITLE_STATES: SubtitleState[] = [
    'pending',
    'searching',
    'syncing',
    'translating',
    'generating',
    'ready',
    'none',
    'failed',
  ];

  it('describes every subtitle state with a label and an icon', () => {
    for (const state of SUBTITLE_STATES) {
      const badge = subtitleBadge(state);
      expect(badge.kind, state).toBe('subtitles');
      expect(badge.label, state).toBe(subtitleStateLabel(state));
      expect(badge.icon, state).not.toBe('');
      expect(badge.tone, state).not.toBe('');
    }
    expect(subtitleBadge('ready')).toMatchObject({
      kind: 'subtitles',
      label: 'Subtitles ready',
      tone: 'ready',
    });
    expect(subtitleBadge('generating')).toMatchObject({
      label: 'Generating subtitles',
      tone: 'busy',
    });
    expect(subtitleBadge('none')).toMatchObject({ tone: 'muted' });
  });

  it('is a different pill than the media badge of the same item', () => {
    const media = mediaBadge('ready');
    const subtitles = subtitleBadge('generating');
    expect(media.kind).not.toBe(subtitles.kind);
    expect(media.label).not.toBe(subtitles.label);
  });
});

describe('download progress text (S2)', () => {
  const GB = 1024 ** 3;

  it('sizes a byte count in binary units', () => {
    expect(formatSize(1.4 * GB)).toBe('1.4 GB');
    expect(formatSize(2.3 * GB)).toBe('2.3 GB');
    expect(formatSize(512 * 1024 ** 2)).toBe('512.0 MB');
    expect(formatSize(0)).toBe('0 B');
  });

  it('renders the percent with the downloaded and total size', () => {
    const progress = {
      fraction: 0.62,
      downloadedBytes: Math.round(1.4 * GB),
      totalBytes: Math.round(2.3 * GB),
      etaSeconds: 360,
    };
    expect(progressPercent(progress)).toBe(62);
    expect(progressLabel(progress)).toBe('62% · 1.4 of 2.3 GB');
  });

  it('falls back to the percent when the total size is unknown', () => {
    expect(
      progressLabel({
        fraction: 0.5,
        downloadedBytes: 0,
        totalBytes: 0,
        etaSeconds: null,
      }),
    ).toBe('50%');
  });

  it('names the release only for a saved measurement', () => {
    const live = {
      fraction: 0.99,
      downloadedBytes: 99,
      totalBytes: 100,
      etaSeconds: null,
    };
    expect(savedLabel(live)).toBeNull();
    expect(savedLabel({ ...live, savedFrom: 'Release A' })).toBe(
      'Downloaded so far from Release A',
    );
  });

  it('clamps a fraction outside 0..1', () => {
    expect(
      progressPercent({
        fraction: 1.4,
        downloadedBytes: 0,
        totalBytes: 0,
        etaSeconds: null,
      }),
    ).toBe(100);
  });

  it('renders the time left when qBittorrent knows it', () => {
    expect(etaLabel(360)).toBe('~6 min left');
    expect(etaLabel(30)).toBe('~1 min left');
    expect(etaLabel(7200)).toBe('~2 h left');
    expect(etaLabel(5400)).toBe('~1 h 30 min left');
  });

  it('has no time left when the estimate is unknown', () => {
    expect(etaLabel(null)).toBeNull();
    expect(etaLabel(undefined)).toBeNull();
    expect(etaLabel(0)).toBeNull();
    expect(etaLabel(-5)).toBeNull();
  });
});

describe('errorLabel', () => {
  it('explains a known error code in a sentence', async () => {
    const { errorLabel } = await import('../src/lib/library');
    expect(errorLabel('metadata_timeout')).toMatch(/swarm/);
  });

  it('shows an unknown code as is', async () => {
    const { errorLabel } = await import('../src/lib/library');
    expect(errorLabel('something_new')).toBe('something_new');
  });
});

describe('library membership (S6)', () => {
  it('labels the toggle with the action it performs', () => {
    expect(libraryToggle(false, 'Parasite')).toEqual({
      pressed: false,
      glyph: '+',
      label: 'Add Parasite to library',
    });
    expect(libraryToggle(true, 'Parasite')).toEqual({
      pressed: true,
      glyph: '✓',
      label: 'Remove Parasite from library',
    });
  });

  it('offers Download for an item that was added but never downloaded', () => {
    expect(needsDownload(item({ mediaState: 'not-downloaded' }))).toBe(true);
    expect(needsDownload(item({ mediaState: 'ready' }))).toBe(false);
    expect(needsDownload(item({ mediaState: 'searching' }))).toBe(false);
    // A not-downloaded item is not playable: there is nothing to play yet.
    expect(isPlayable(item({ mediaState: 'not-downloaded' }))).toBe(false);
  });

  it('gives the not-downloaded pill its own icon and tone', () => {
    expect(mediaBadge('not-downloaded')).toEqual({
      kind: 'media',
      label: 'Not downloaded',
      icon: '＋',
      tone: 'muted',
    });
  });
});

describe('upgrade label (S8)', () => {
  it('says nothing when the item is not upgrading', () => {
    expect(upgradeLabel(null)).toBeNull();
    expect(upgradeLabel(undefined)).toBeNull();
  });

  it('names the resolution the upgrade targets', () => {
    expect(
      upgradeLabel({
        state: 'downloading',
        quality: '1080p WEB-DL H.264',
        progress: null,
      }),
    ).toBe('Upgrading to 1080p…');
  });

  it('falls back to a generic target when the quality is unknown', () => {
    expect(
      upgradeLabel({ state: 'downloading', quality: null, progress: null }),
    ).toBe('Upgrading to a better version…');
  });

  it('describes the search and the import steps', () => {
    expect(
      upgradeLabel({ state: 'searching', quality: null, progress: null }),
    ).toBe('Looking for a better version…');
    expect(
      upgradeLabel({
        state: 'importing',
        quality: '2160p BluRay H.265',
        progress: null,
      }),
    ).toBe('Importing 2160p…');
    expect(
      upgradeLabel({ state: 'importing', quality: null, progress: null }),
    ).toBe('Importing the new version…');
  });
});

describe('list partitioning (S5/S6/S7)', () => {
  it('collects the movies of one list, in library order (S7)', () => {
    const korean = item({ id: 1, listIds: [2] });
    const both = item({ id: 2, listIds: [1, 2] });
    const other = item({ id: 3, listIds: [1] });

    expect(itemsOfList([korean, both, other], 2)).toEqual([korean, both]);
    expect(itemsOfList([korean, both, other], 1)).toEqual([both, other]);
    expect(itemsOfList([korean, both, other], 9)).toEqual([]);
  });

  it('keeps the unlisted rows for the section after the cards (S5)', () => {
    const loose = item({ id: 1, listIds: [] });
    const listed = item({ id: 2, listIds: [1] });

    expect(unlistedItems([loose, listed])).toEqual([loose]);
    // S6: every movie in a list means the loose section is empty — hidden.
    expect(unlistedItems([listed])).toEqual([]);
  });
});

describe('playerTitle', () => {
  it('is the title of the library item being played', () => {
    const items = [
      item({ id: 7, tmdbId: 496, title: 'Other' }),
      item({ id: 9, tmdbId: 603, title: 'The Matrix' }),
    ];
    expect(playerTitle(items, 9)).toBe('The Matrix');
  });

  it('is empty when the item is gone', () => {
    expect(playerTitle([item({ id: 7, tmdbId: 496 })], 9)).toBe('');
    expect(playerTitle([], 9)).toBe('');
  });
});
