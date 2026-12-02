import { describe, it, expect } from 'vitest';
import type { LibraryItem, MediaState, SubtitleState } from '../src/lib/api';
import {
  canRetrySubtitles,
  findLibraryItem,
  isPlayable,
  mediaStateLabel,
  playerBackHref,
  readyLibraryItem,
  subtitleStateLabel,
} from '../src/lib/library';

function item(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 1,
    tmdbId: 603,
    imdbId: null,
    mediaType: 'movie',
    title: 'The Matrix',
    year: 1999,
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
    ];
    for (const state of states) {
      expect(mediaStateLabel(state), state).not.toBe('');
    }
    expect(mediaStateLabel('ready')).toBe('Ready');
    expect(mediaStateLabel('no-torrent-found')).toBe('No release found');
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
