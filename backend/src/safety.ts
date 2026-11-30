/**
 * Pre-download safety check: what the torrent actually contains.
 *
 * A magnet is added paused and its file list is inspected before anything is
 * downloaded. New releases attract fakes, so a payload with no playable video,
 * with executables, or that is only a password-protected archive is rejected
 * (the orchestrator then tries the next candidate).
 */

export interface TorrentFile {
  /** Path inside the torrent, e.g. `Movie.2024.1080p/movie.mkv`. */
  name: string;
  size: number;
}

export interface SafetyVerdict {
  ok: boolean;
  /** Rejection code; absent when `ok`. */
  reason?: 'no-video' | 'executable' | 'archive-only';
  /** Largest playable video file — the main feature the import will use. */
  mainVideo?: TorrentFile;
}

/** Extensions the import service also uses to find the main feature. */
export const VIDEO_EXTENSIONS: readonly string[] = [
  '.mkv',
  '.mp4',
  '.avi',
  '.mov',
  '.webm',
  '.m2ts',
  '.ts',
  '.mpeg',
  '.mpg',
  '.wmv',
];

const EXECUTABLE_EXTENSIONS = [
  '.exe',
  '.lnk',
  '.bat',
  '.cmd',
  '.scr',
  '.pif',
  '.msi',
  '.vbs',
  '.ps1',
  '.com',
];

const ARCHIVE_EXTENSIONS = ['.rar', '.zip', '.7z', '.001'];

/** Lowercase suffix of the last path segment (`a.b.MKV` → `.mkv`). */
function extensionOf(name: string): string {
  const base = name.split('/').pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot === -1 ? '' : base.slice(dot).toLowerCase();
}

export function classifyFiles(files: readonly TorrentFile[]): SafetyVerdict {
  if (
    files.some((file) => EXECUTABLE_EXTENSIONS.includes(extensionOf(file.name)))
  ) {
    return { ok: false, reason: 'executable' };
  }

  let mainVideo: TorrentFile | undefined;
  let hasArchive = false;
  for (const file of files) {
    const ext = extensionOf(file.name);
    if (VIDEO_EXTENSIONS.includes(ext)) {
      if (!mainVideo || file.size > mainVideo.size) mainVideo = file;
    } else if (ARCHIVE_EXTENSIONS.includes(ext)) {
      hasArchive = true;
    }
  }

  if (mainVideo) {
    // A playable video is enough; extras (subtitles, an archive of samples)
    // do not make the release unsafe on their own.
    return { ok: true, mainVideo };
  }
  return { ok: false, reason: hasArchive ? 'archive-only' : 'no-video' };
}
