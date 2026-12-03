/**
 * The remove dialog's rules (S7), independent of React so they are testable.
 *
 * The dialog asks what to delete from disk when a movie leaves the library.
 * Subtitles fetched from a source are easy to get again; AI-generated or
 * transcribed ones took GPU time, so they are **kept by default** (L4: kept
 * subtitles mean "the movie leaves the library, the files stay and are reused
 * if the movie is added again").
 */

import type {
  RemovalPreview,
  RemovalSelection,
  RemovalTrack,
} from './api';
import { formatSize } from './library';

/** The three groups the dialog offers, in display order. */
export const REMOVAL_GROUPS = ['video', 'downloaded', 'ai'] as const;

export type RemovalGroup = (typeof REMOVAL_GROUPS)[number];

/** Tracks of one group: subtitles only, the video is its own row. */
export function tracksOfKind(
  preview: RemovalPreview,
  kind: RemovalTrack['kind'],
): RemovalTrack[] {
  return preview.tracks.filter((track) => track.kind === kind);
}

/**
 * What the dialog starts with: everything that is cheap to get again is
 * selected, the AI tracks are not. A group with nothing in it starts
 * unchecked, so the summary never promises to delete something that is not
 * there.
 */
export function defaultSelection(
  preview: RemovalPreview | null,
): RemovalSelection {
  const hasVideo = preview !== null && preview.video !== null;
  const downloaded = preview ? tracksOfKind(preview, 'downloaded') : [];
  return {
    deleteVideo: hasVideo,
    deleteDownloadedSubtitles: downloaded.length > 0,
    deleteAiSubtitles: false,
  };
}

/** `{ id }` keys of the tracks a selection deletes. */
export function selectedTracks(
  preview: RemovalPreview,
  selection: RemovalSelection,
): RemovalTrack[] {
  return preview.tracks.filter((track) =>
    track.kind === 'ai'
      ? selection.deleteAiSubtitles
      : selection.deleteDownloadedSubtitles,
  );
}

/** True when the selection deletes nothing: a pure "remove from library". */
export function deletesNothing(selection: RemovalSelection): boolean {
  return (
    !selection.deleteVideo &&
    !selection.deleteDownloadedSubtitles &&
    !selection.deleteAiSubtitles
  );
}

/**
 * True when the backend will do a full removal: every group selected, which
 * deletes the folder, the torrent and the row (T15). Anything else archives
 * the item and keeps what was not selected.
 */
export function isFullRemoval(selection: RemovalSelection): boolean {
  return (
    selection.deleteVideo &&
    selection.deleteDownloadedSubtitles &&
    selection.deleteAiSubtitles
  );
}

/** One checkbox of the dialog. */
export interface RemovalOption {
  group: RemovalGroup;
  label: string;
  /** Secondary line: sources, languages, how it was made. */
  detail: string;
  /** Right-aligned size/count, when known. */
  meta: string | null;
  checked: boolean;
}

function fileCount(count: number): string {
  return count === 1 ? '1 file' : `${count} files`;
}

function sizeOf(bytes: number | null): string | null {
  return bytes === null || bytes <= 0 ? null : formatSize(bytes);
}

/** Languages of a group, upper-cased and deduplicated, for the detail line. */
function languages(tracks: RemovalTrack[]): string {
  const codes: string[] = [];
  for (const track of tracks) {
    const code = track.language.trim().toUpperCase();
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes.join(', ');
}

/** Source names of a group, deduplicated and human-readable. */
const SOURCE_LABELS: Record<string, string> = {
  sidecar: 'release file',
  opensubtitles: 'OpenSubtitles',
  subdl: 'Subdl',
  translated: 'translated',
  generated: 'transcribed',
};

function sourcesOf(tracks: RemovalTrack[]): string {
  const labels: string[] = [];
  for (const track of tracks) {
    const label = SOURCE_LABELS[track.source] ?? track.source;
    if (!labels.includes(label)) labels.push(label);
  }
  return labels.join(', ');
}

function groupMeta(tracks: RemovalTrack[]): string | null {
  if (tracks.length === 0) return null;
  const bytes = tracks.reduce(
    (total, track) => total + (track.sizeBytes ?? 0),
    0,
  );
  const size = sizeOf(bytes > 0 ? bytes : null);
  return size ? `${fileCount(tracks.length)} · ${size}` : fileCount(tracks.length);
}

/** The rows of the dialog, in order, with what they delete. */
export function removalOptions(
  preview: RemovalPreview,
  selection: RemovalSelection,
): RemovalOption[] {
  const downloaded = tracksOfKind(preview, 'downloaded');
  const ai = tracksOfKind(preview, 'ai');
  const options: RemovalOption[] = [];

  if (preview.video) {
    options.push({
      group: 'video',
      label: 'Video file',
      detail: 'The movie itself, as imported into the library folder',
      meta: sizeOf(preview.video.sizeBytes),
      checked: selection.deleteVideo,
    });
  }
  if (downloaded.length > 0) {
    options.push({
      group: 'downloaded',
      label: 'Downloaded subtitles',
      detail: `${languages(downloaded)} — ${sourcesOf(downloaded)} (easy to fetch again)`,
      meta: groupMeta(downloaded),
      checked: selection.deleteDownloadedSubtitles,
    });
  }
  if (ai.length > 0) {
    options.push({
      group: 'ai',
      label: 'AI / transcribed subtitles',
      detail: `${languages(ai)} — ${sourcesOf(ai)} (cost GPU time; kept by default)`,
      meta: groupMeta(ai),
      checked: selection.deleteAiSubtitles,
    });
  }
  return options;
}

/**
 * The live summary of a choice: what is deleted, what is kept, and the fact
 * that kept subtitles come back if the movie is added again (S7, L4).
 */
export function removalSummary(
  preview: RemovalPreview,
  selection: RemovalSelection,
): string {
  const deleted: string[] = [];
  const kept: string[] = [];
  const videoSize = sizeOf(preview.video?.sizeBytes ?? null);

  if (preview.video) {
    if (selection.deleteVideo) {
      deleted.push(videoSize ? `video (${videoSize})` : 'video');
    } else {
      kept.push('video');
    }
  }

  const groups: { label: string; tracks: RemovalTrack[]; del: boolean }[] = [
    {
      label: 'downloaded subtitles',
      tracks: tracksOfKind(preview, 'downloaded'),
      del: selection.deleteDownloadedSubtitles,
    },
    {
      label: 'AI subtitles',
      tracks: tracksOfKind(preview, 'ai'),
      del: selection.deleteAiSubtitles,
    },
  ];
  for (const group of groups) {
    if (group.tracks.length === 0) continue;
    (group.del ? deleted : kept).push(group.label);
  }

  if (isFullRemoval(selection)) {
    return 'Deletes the movie and everything on disk — nothing is kept.';
  }

  const parts: string[] = [
    deleted.length > 0
      ? `Deletes: ${deleted.join(', ')}.`
      : 'Deletes nothing on disk.',
  ];
  if (kept.length > 0) {
    parts.push(
      `Keeps: ${kept.join(', ')} — the movie leaves the library and the kept subtitles are reused if you add it again.`,
    );
  }
  return parts.join(' ');
}

/** The label of the confirm button: it says what it does. */
export function removalActionLabel(selection: RemovalSelection): string {
  if (isFullRemoval(selection)) return 'Remove and delete';
  if (deletesNothing(selection)) return 'Remove from library';
  return 'Remove and delete selected';
}
