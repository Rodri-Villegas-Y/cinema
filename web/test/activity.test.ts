import { describe, it, expect } from 'vitest';
import type {
  EventLevel,
  ItemEvent,
  LibraryItem,
  MediaState,
  SubtitleState,
} from '../src/lib/api';
import {
  formatEventTime,
  isTerminal,
  levelClass,
  newestFirst,
} from '../src/lib/activity';

function item(
  mediaState: MediaState,
  subtitleState: SubtitleState = 'pending',
): LibraryItem {
  return {
    id: 1,
    tmdbId: 603,
    imdbId: null,
    mediaType: 'movie',
    title: 'The Matrix',
    year: 1999,
    posterPath: null,
    mediaState,
    subtitleState,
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
  };
}

function event(id: number, overrides: Partial<ItemEvent> = {}): ItemEvent {
  return {
    id,
    at: 0,
    stage: 'download',
    level: 'info',
    message: `event ${id}`,
    ...overrides,
  };
}

describe('formatEventTime', () => {
  it('formats a timestamp as YYYY-MM-DD - HH:MM:SS in local time', () => {
    const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
    expect(formatEventTime(at)).toBe('2026-01-02 - 03:04:05');
  });

  it('pads every field and handles midnight and noon', () => {
    expect(formatEventTime(new Date(2026, 0, 2, 0, 0, 0).getTime())).toBe(
      '2026-01-02 - 00:00:00',
    );
    expect(formatEventTime(new Date(2026, 0, 2, 12, 30, 9).getTime())).toBe(
      '2026-01-02 - 12:30:09',
    );
    expect(formatEventTime(new Date(2026, 0, 2, 23, 59, 59).getTime())).toBe(
      '2026-01-02 - 23:59:59',
    );
  });

  it('shows a placeholder for an unusable timestamp', () => {
    expect(formatEventTime(Number.NaN)).toBe('--:--:--');
  });
});

describe('levelClass', () => {
  it('maps each level to its row modifier', () => {
    const levels: EventLevel[] = ['info', 'warn', 'error'];
    for (const level of levels) {
      expect(levelClass(level)).toBe(`activity__row--${level}`);
    }
  });

  it('falls back to info for a level it does not know', () => {
    expect(levelClass('debug' as EventLevel)).toBe('activity__row--info');
    expect(levelClass('')).toBe('activity__row--info');
  });
});

describe('isTerminal', () => {
  it('is done when the media is ready and the subtitles are settled', () => {
    for (const subtitles of ['ready', 'none', 'failed'] as SubtitleState[]) {
      expect(isTerminal(item('ready', subtitles)), subtitles).toBe(true);
    }
  });

  it('keeps polling while the media is ready but subtitles still work', () => {
    for (const subtitles of [
      'pending',
      'searching',
      'syncing',
      'translating',
      'generating',
    ] as SubtitleState[]) {
      expect(isTerminal(item('ready', subtitles)), subtitles).toBe(false);
    }
  });

  it('is done when the media stopped for good', () => {
    for (const state of [
      'failed',
      'stalled',
      'rejected',
      'no-torrent-found',
    ] as MediaState[]) {
      expect(isTerminal(item(state)), state).toBe(true);
    }
  });

  it('keeps polling while the media is still in flight', () => {
    for (const state of [
      'requested',
      'searching',
      'downloading',
      'importing',
    ] as MediaState[]) {
      expect(isTerminal(item(state)), state).toBe(false);
    }
  });

  it('is not terminal without an item', () => {
    expect(isTerminal(null)).toBe(false);
    expect(isTerminal(undefined)).toBe(false);
  });
});

describe('newestFirst', () => {
  it('reverses the backend order without mutating it', () => {
    const events = [event(1), event(2), event(3)];
    expect(newestFirst(events).map((e) => e.id)).toEqual([3, 2, 1]);
    expect(events.map((e) => e.id)).toEqual([1, 2, 3]);
  });

  it('sorts by id even when the input is unordered', () => {
    expect(newestFirst([event(2), event(7), event(5)]).map((e) => e.id)).toEqual(
      [7, 5, 2],
    );
  });

  it('handles an empty list', () => {
    expect(newestFirst([])).toEqual([]);
  });
});

