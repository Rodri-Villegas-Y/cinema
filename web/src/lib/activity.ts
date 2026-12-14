/**
 * Activity log presentation (T17, L51).
 *
 * The backend records one short line per transition of an item; this module is
 * the pure part of showing them: the clock, the level colour and the decision
 * whether the item is finished (a finished item is not polled any more).
 */

import type { EventLevel, ItemEvent, LibraryItem } from './api';

/** The web app has no WebSocket client: the log is polled while it works. */

/** Media states that will not move on their own any more. */
const TERMINAL_MEDIA_STATES: LibraryItem['mediaState'][] = [
  'failed',
  'stalled',
  'rejected',
  'no-torrent-found',
];

/** Subtitle states that finish a job (a `ready` item may still be working). */
const TERMINAL_SUBTITLE_STATES: LibraryItem['subtitleState'][] = [
  'ready',
  'none',
  'failed',
];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local day and clock time of an event, `YYYY-MM-DD - HH:MM:SS`. */
export function formatEventTime(at: number): string {
  if (!Number.isFinite(at)) return '--:--:--';
  const date = new Date(at);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}`;
  return `${day} - ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(
    date.getSeconds(),
  )}`;
}

/** Row modifier for a level; an unknown level reads as plain information. */
export function levelClass(level: EventLevel | string): string {
  const known: EventLevel[] = ['info', 'warn', 'error'];
  const safe = known.includes(level as EventLevel)
    ? (level as EventLevel)
    : 'info';
  return `activity__row--${safe}`;
}

/**
 * True when nothing else can happen to the item: the media stopped for good,
 * or it is playable and the subtitle job reached an end state. A `ready` item
 * whose subtitles are still working keeps polling, because that is exactly the
 * case where the user wants to watch the log.
 */
export function isTerminal(item: LibraryItem | null | undefined): boolean {
  if (!item) return false;
  if (TERMINAL_MEDIA_STATES.includes(item.mediaState)) return true;
  return (
    item.mediaState === 'ready' &&
    TERMINAL_SUBTITLE_STATES.includes(item.subtitleState)
  );
}

/** Newest event first, for the list; the input array is left untouched. */
export function newestFirst(events: readonly ItemEvent[]): ItemEvent[] {
  return [...events].sort((a, b) => b.id - a.id);
}
