/**
 * Library presentation helpers.
 *
 * The two state machines on an item (media and subtitles) are independent:
 * the Play button appears as soon as *media* is `ready`, whatever the
 * subtitle job is doing (see docs/ARCHITECTURE.md).
 */

import type {
  DownloadProgress,
  ItemUpgrade,
  LibraryItem,
  MediaState,
  SubtitleState,
} from './api';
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
  'not-downloaded': 'Not downloaded',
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

/**
 * How a pill looks: colour is never the only signal (S3), so every badge also
 * carries a text label and an icon.
 */
export type BadgeTone = 'ready' | 'busy' | 'warn' | 'error' | 'muted';

/** One status pill of a library card (S3: media and subtitles are separate). */
export interface StateBadge {
  /** Which state machine the pill reports. */
  kind: 'media' | 'subtitles';
  label: string;
  /** Short glyph rendered inside the pill. */
  icon: string;
  tone: BadgeTone;
}

const MEDIA_STATE_TONES: Record<MediaState, BadgeTone> = {
  requested: 'busy',
  searching: 'busy',
  downloading: 'busy',
  importing: 'busy',
  ready: 'ready',
  'no-torrent-found': 'warn',
  stalled: 'warn',
  rejected: 'error',
  failed: 'error',
  'not-downloaded': 'muted',
};

const MEDIA_STATE_ICONS: Record<MediaState, string> = {
  requested: '…',
  searching: '…',
  downloading: '↓',
  importing: '⇩',
  ready: '▶',
  'no-torrent-found': '⚠',
  stalled: '⚠',
  rejected: '⊘',
  failed: '✕',
  'not-downloaded': '＋',
};

const SUBTITLE_STATE_TONES: Record<SubtitleState, BadgeTone> = {
  pending: 'busy',
  searching: 'busy',
  syncing: 'busy',
  translating: 'busy',
  generating: 'busy',
  ready: 'ready',
  none: 'muted',
  failed: 'error',
};

const SUBTITLE_STATE_ICONS: Record<SubtitleState, string> = {
  pending: 'CC',
  searching: 'CC',
  syncing: 'CC',
  translating: 'CC',
  generating: '✦',
  ready: 'CC',
  none: 'CC',
  failed: '✕',
};

/** Media pill of an item: label + icon + tone, never colour alone (S3). */
export function mediaBadge(state: MediaState): StateBadge {
  return {
    kind: 'media',
    label: mediaStateLabel(state),
    icon: MEDIA_STATE_ICONS[state] ?? '·',
    tone: MEDIA_STATE_TONES[state] ?? 'muted',
  };
}

/**
 * The media pill of a library item: a download that gets nothing says why
 * instead of "Downloading". The stored state does not change.
 */
export function itemBadge(
  item: LibraryItem | null | undefined,
): StateBadge {
  const badge = mediaBadge(item?.mediaState ?? 'not-downloaded');
  if (item?.mediaState !== 'downloading') return badge;
  switch (item.progress?.waiting) {
    case 'peers':
      return { ...badge, label: 'Waiting for peers', icon: '…', tone: 'warn' };
    case 'queued':
      return { ...badge, label: 'Queued', icon: '…' };
    default:
      return badge;
  }
}

/** Subtitle pill of an item: the second, independent pill of the card (S3). */
export function subtitleBadge(state: SubtitleState): StateBadge {
  return {
    kind: 'subtitles',
    label: subtitleStateLabel(state),
    icon: SUBTITLE_STATE_ICONS[state] ?? '·',
    tone: SUBTITLE_STATE_TONES[state] ?? 'muted',
  };
}

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** The unit a byte count reads best in (binary, like qBittorrent counts). */
function unitIndex(bytes: number): number {
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < SIZE_UNITS.length - 1) {
    value /= 1024;
    index += 1;
  }
  return index;
}

function decimals(index: number): number {
  // Raw bytes are counted, everything else gets one decimal.
  return index === 0 ? 0 : 1;
}

function inUnit(bytes: number, index: number): string {
  return (bytes / 1024 ** index).toFixed(decimals(index));
}

/** `1.4 GB`: binary units, since qBittorrent counts in 1024s (S2). */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const index = unitIndex(bytes);
  return `${inUnit(bytes, index)} ${SIZE_UNITS[index]}`;
}

/** Percent 0..100, rounded for display (S2). */
export function progressPercent(progress: DownloadProgress): number {
  if (!Number.isFinite(progress.fraction)) return 0;
  return Math.max(0, Math.min(100, Math.round(progress.fraction * 100)));
}

/** `62% · 1.4 of 2.3 GB` — or just the percent while the size is unknown. */
export function progressLabel(progress: DownloadProgress): string {
  const percent = progressPercent(progress);
  const { downloadedBytes, totalBytes } = progress;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    return downloadedBytes > 0
      ? `${percent}% · ${formatSize(downloadedBytes)}`
      : `${percent}%`;
  }
  // One unit for both numbers: `1.4 of 2.3 GB`, not `1.4 GB of 2.3 GB`.
  const index = unitIndex(totalBytes);
  return (
    `${percent}% · ${inUnit(downloadedBytes, index)} of ` +
    `${inUnit(totalBytes, index)} ${SIZE_UNITS[index]}`
  );
}

/** Which release the saved bar belongs to; `null` for a live download. */
export function savedLabel(progress: DownloadProgress): string | null {
  return progress.savedFrom
    ? `Downloaded so far from ${progress.savedFrom}`
    : null;
}

/**
 * The release named under the detail page's bar: the one the saved data came
 * from, otherwise the one downloading now.
 */
export function releaseLine(item: LibraryItem): string | null {
  const saved = item.progress ? savedLabel(item.progress) : null;
  if (saved) return saved;
  return item.mediaState === 'downloading' ? item.selectedTitle : null;
}

/** `~6 min left`; `null` when qBittorrent has no estimate (S2). */
export function etaLabel(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined) return null;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `~${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `~${hours} h left` : `~${hours} h ${rest} min left`;
}

/** Playable now: only the media state decides, subtitles never block. */
export function isPlayable(item: LibraryItem): boolean {
  return item.mediaState === 'ready';
}

/**
 * A movie that is in the library but was never downloaded (S6): its card
 * offers Download instead of a play hint.
 */
export function needsDownload(item: LibraryItem): boolean {
  return item.mediaState === 'not-downloaded';
}

/**
 * S7: the movies of one user list, in library order. A list is an internal
 * filter, not a separate page — the Library grid renders them exactly as it
 * renders the unfiltered rows.
 */
export function itemsOfList(
  items: LibraryItem[],
  listId: number,
): LibraryItem[] {
  return items.filter((item) => item.listIds.includes(listId));
}

/**
 * S5: rows that belong to no list; they render after the list cards. S6: when
 * every movie is in a list this is empty and the section is hidden.
 */
export function unlistedItems(items: LibraryItem[]): LibraryItem[] {
  return items.filter((item) => item.listIds.length === 0);
}

/**
 * The library membership toggle of a card (S6): `✓` + "Remove … from
 * library" when the movie is in the library, `+` + "Add … to library" when
 * it is not. The labels are the accessible names, so the glyph is never the
 * only signal.
 */
export interface LibraryToggle {
  pressed: boolean;
  glyph: string;
  label: string;
}

export function libraryToggle(
  inLibrary: boolean,
  title: string,
): LibraryToggle {
  return inLibrary
    ? { pressed: true, glyph: '✓', label: `Remove ${title} from library` }
    : { pressed: false, glyph: '+', label: `Add ${title} to library` };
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

/**
 * S8: the resolution a stored quality label starts with (`1080p WEB-DL
 * H.264` → `1080p`), or `null` when it does not name one.
 */
export function upgradeResolution(quality: string | null): string | null {
  const first = (quality ?? '').trim().split(/\s+/)[0] ?? '';
  return /^\d{3,4}p$/.test(first) ? first : null;
}

/**
 * S8: what the Detail screen and the Library card say while a better version
 * is on its way ("Upgrading to 1080p…"). `null` = no upgrade in flight.
 */
export function upgradeLabel(
  upgrade: ItemUpgrade | null | undefined,
): string | null {
  if (!upgrade) return null;
  const target = upgradeResolution(upgrade.quality);
  switch (upgrade.state) {
    case 'searching':
      return 'Looking for a better version…';
    case 'downloading':
      return target
        ? `Upgrading to ${target}…`
        : 'Upgrading to a better version…';
    case 'importing':
      return target ? `Importing ${target}…` : 'Importing the new version…';
    default:
      return null;
  }
}

const ERROR_LABELS: Record<string, string> = {
  metadata_timeout:
    'No peers answered for this release (dead or tiny swarm). Try again later or pick another release.',
  stalled: 'The download stopped receiving data.',
  'no-video': 'The release has no video file.',
  files_unknown:
    'The files of this download could not be identified, so nothing was imported.',
  qbt_unavailable: 'qBittorrent is not reachable.',
  indexer_unavailable: 'The indexer is not reachable.',
};

/** A human sentence for an item error code; unknown codes are shown as is. */
export function errorLabel(code: string): string {
  return ERROR_LABELS[code] ?? code;
}

/** The title the player shows: the library item's, `''` when it is gone. */
export function playerTitle(
  items: readonly LibraryItem[],
  itemId: number,
): string {
  return items.find((entry) => entry.id === itemId)?.title ?? '';
}
