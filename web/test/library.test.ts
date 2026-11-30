import { describe, it, expect } from 'vitest';
import type { LibraryItem, MediaState } from '../src/lib/api';
import {
  findLibraryItem,
  isPlayable,
  mediaStateLabel,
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
