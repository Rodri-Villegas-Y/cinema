/**
 * Library presentation helpers.
 *
 * The two state machines on an item (media and subtitles) are independent:
 * the Play button appears as soon as *media* is `ready`, whatever the
 * subtitle job is doing (see docs/ARCHITECTURE.md).
 */

import type { LibraryItem, MediaState, SubtitleState } from './api';
import { movieHref } from './routes';

const MEDIA_STATE_LABELS: Record<MediaState, string> = {
  requested: 'Requested',
  searching: 'Searching for a release',
  downloading: 'Downloading',
  importing: 'Importing',
  ready: 'Ready',
  'no-torrent-found': 'No release found',
  stalled: 'Download stalled',
  rejected: 'Release rejected',
  failed: 'Failed',
};

const SUBTITLE_STATE_LABELS: Record<SubtitleState, string> = {
  pending: 'Subtitles pending',
  searching: 'Looking for subtitles',
  syncing: 'Syncing subtitles',
  translating: 'Translating subtitles',
  generating: 'Generating subtitles',
  ready: 'Subtitles ready',
  none: 'No subtitles',
  failed: 'Subtitles failed',
};

/** A state the backend added later still gets shown, never swallowed. */
export function mediaStateLabel(state: MediaState): string {
  return MEDIA_STATE_LABELS[state] ?? state;
}

export function subtitleStateLabel(state: SubtitleState): string {
  return SUBTITLE_STATE_LABELS[state] ?? state;
}

/** Playable now: only the media state decides, subtitles never block. */
export function isPlayable(item: LibraryItem): boolean {
  return item.mediaState === 'ready';
}

/** The library entry for a TMDB movie, if it was ever requested. */
export function findLibraryItem(
  items: LibraryItem[],
  tmdbId: number,
): LibraryItem | null {
  return items.find((item) => item.tmdbId === tmdbId) ?? null;
}

/** The same entry only when it can be watched right now. */
export function readyLibraryItem(
  items: LibraryItem[],
  tmdbId: number,
): LibraryItem | null {
  const item = findLibraryItem(items, tmdbId);
  return item && isPlayable(item) ? item : null;
}

/** Subtitle states where asking for another search makes sense (L24 rule 8). */
const RETRYABLE_SUBTITLE_STATES: SubtitleState[] = ['none', 'failed'];

/**
 * True when the detail page should offer "Search subtitles again": the last
 * attempt finished without (usable) subtitles or failed outright. A queued or
 * running job is never retried, so a double click cannot queue it twice.
 */
export function canRetrySubtitles(
  item: LibraryItem | null | undefined,
): boolean {
  return Boolean(
    item && RETRYABLE_SUBTITLE_STATES.includes(item.subtitleState),
  );
}

/**
 * Where the player's Back button goes (S18): the detail page of the movie
 * being played. The player only knows the library item id; the item is the
 * one place where that id and the TMDB id meet. `/library` is the fallback
 * for an item that is no longer listed (deleted while playing).
 */
export function playerBackHref(
  items: readonly LibraryItem[],
  itemId: number,
): string {
  const item = items.find((entry) => entry.id === itemId) ?? null;
  return item ? movieHref(item.tmdbId) : '/library';
}

const ERROR_LABELS: Record<string, string> = {
  metadata_timeout:
    'No peers answered for this release (dead or tiny swarm). Try again later or pick another release.',
  stalled: 'The download stopped receiving data.',
  'no-video': 'The release has no video file.',
  qbt_unavailable: 'qBittorrent is not reachable.',
  indexer_unavailable: 'The indexer is not reachable.',
};

/** A human sentence for an item error code; unknown codes are shown as is. */
export function errorLabel(code: string): string {
  return ERROR_LABELS[code] ?? code;
}
