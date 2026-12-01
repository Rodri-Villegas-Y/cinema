/**
 * Import service — the `importing → ready` step of the media state machine.
 *
 * T7 leaves a completed download in `importing` with `download_path` pointing
 * at the torrent's content. This service picks the main video, hardlinks it
 * into the Jellyfin library as
 * `media/movies/<Title> (<Year>) [tmdbid-<id>]/<Title> (<Year>).<ext>`,
 * marks the item `ready` and enqueues the subtitle job (T10). A Jellyfin scan
 * is requested afterwards, but it is best-effort: it never rolls back `ready`.
 *
 * Nothing here starts a timer: `index.ts` calls `startPoller`, tests call
 * `importDownload` / `pollImports` directly.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Jellyfin } from './jellyfin.js';
import type { LibraryItem, LibraryStore } from './library.js';
import { VIDEO_EXTENSIONS } from './safety.js';
import type { Events } from './events.js';

const DEFAULT_JELLYFIN_TRIES = 5;
const DEFAULT_JELLYFIN_RETRY_MS = 2000;

/**
 * Link failures that only mean "this filesystem cannot hardlink", where a
 * copy is the correct degraded behaviour. Beyond the obvious EXDEV, Windows
 * host bind mounts (the reference deployment) answer EPERM/ENOTSUP, while
 * EMLINK/EINVAL show up on network shares and exFAT volumes.
 */
const LINK_LIMITATION_CODES = new Set([
  'EXDEV',
  'EPERM',
  'ENOTSUP',
  'EMLINK',
  'EINVAL',
]);

export interface ImportsOptions {
  library: LibraryStore;
  /**
   * `LIBRARY_DIR` (the media root, mounted at `/library`): media is written
   * under `${libraryDir}/media/movies`, next to `${libraryDir}/torrents`, so
   * the hardlink never crosses a filesystem.
   */
  libraryDir: string;
  /** Jellyfin client; omitted when Jellyfin is not configured. */
  jellyfin?: Jellyfin;
  /** How many times to look the item up after a scan (default 5). */
  jellyfinTries?: number;
  /** Delay between those lookups (default 2 s → ~10 s in total). */
  jellyfinRetryMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Non-fatal failures: a copy fallback or a Jellyfin miss. */
  onWarning?: (message: string) => void;
  /** Unexpected failures, already persisted on the item. */
  onError?: (error: unknown) => void;
  /**
   * Owner for the movie folders this import creates. The backend runs as
   * root, but the subtitle worker (uid/gid PUID/PGID) must write `.srt` files
   * next to the video (L23). Applied only when the process is root.
   */
  owner?: { uid: number; gid: number };
  /** Injectable for tests; defaults to `process.getuid`. */
  getuid?: () => number;
  /** Injectable for tests; defaults to `fs.chownSync`. */
  chown?: (target: string, uid: number, gid: number) => void;
  /** Per-item activity log (T17); absent → nothing is recorded. */
  events?: Events;
}

export interface Imports {
  importDownload(itemId: number): Promise<void>;
  pollImports(): Promise<void>;
}

interface FileEntry {
  path: string;
  size: number;
}

/** Lowercase suffix of the last path segment (`a.b.MKV` → `.mkv`). */
function extensionOf(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot === -1 ? '' : base.slice(dot).toLowerCase();
}

/** Strip characters a filesystem rejects, then trim surrounding spaces. */
export function sanitizeTitle(title: string): string {
  return title.replace(/[/\\:*?"<>|]/g, '').trim();
}

/** Every regular file under `root`, recursively, with its size. */
function listFiles(root: string): FileEntry[] {
  const entries = fs.readdirSync(root, { recursive: true, encoding: 'utf8' });
  const files: FileEntry[] = [];
  for (const entry of entries) {
    const full = path.join(root, entry);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      // A file that vanished mid-scan (qBittorrent moved it) is not fatal.
      continue;
    }
    if (stat.isFile()) files.push({ path: full, size: stat.size });
  }
  return files;
}

/** Largest file with a video extension — the main feature. */
function pickMainVideo(files: readonly FileEntry[]): FileEntry | null {
  let main: FileEntry | null = null;
  for (const file of files) {
    if (!VIDEO_EXTENSIONS.includes(extensionOf(file.path))) continue;
    if (!main || file.size > main.size) main = file;
  }
  return main;
}

function targetFor(
  item: LibraryItem,
  mediaRoot: string,
  ext: string,
): { dir: string; file: string } {
  const title = sanitizeTitle(item.title) || 'movie';
  const year = item.year ? ` (${item.year})` : '';
  const dir = path.join(mediaRoot, `${title}${year} [tmdbid-${item.tmdbId}]`);
  return { dir, file: path.join(dir, `${title}${year}${ext}`) };
}

export function createImports(options: ImportsOptions): Imports {
  const { library, jellyfin } = options;
  const mediaRoot = path.join(options.libraryDir, 'media', 'movies');
  const jellyfinTries = options.jellyfinTries ?? DEFAULT_JELLYFIN_TRIES;
  const jellyfinRetryMs = options.jellyfinRetryMs ?? DEFAULT_JELLYFIN_RETRY_MS;
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const onWarning = options.onWarning;
  const onError = options.onError;
  const events = options.events;

  function warn(message: string): void {
    onWarning?.(message);
  }

  /**
   * Hardlink `source` to `dest` (the expected path: the torrent keeps
   * seeding without using twice the disk). Filesystems that cannot hardlink
   * (a different device, a Windows host bind mount, a network share) get a
   * copy instead: degraded, but never a failed import.
   */
  /** Give the movie folder (and `media/movies` above it) to the worker user. */
  function shareFolder(dir: string): void {
    if (!options.owner) return;
    const getuid = options.getuid ?? process.getuid?.bind(process);
    if (getuid?.() !== 0) return;
    const chown = options.chown ?? fs.chownSync;
    for (const target of [mediaRoot, dir]) {
      try {
        chown(target, options.owner.uid, options.owner.gid);
      } catch (error) {
        warn(`could not chown ${target}: ${String(error)}`);
      }
    }
  }

  function linkIntoLibrary(
    source: string,
    dest: { dir: string; file: string },
  ): { file: string; mode: 'hardlink' | 'copy' } {
    fs.mkdirSync(dest.dir, { recursive: true });
    shareFolder(dest.dir);
    try {
      fs.linkSync(source, dest.file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // A previous run already linked it (crash between link and update).
      if (code === 'EEXIST') return { file: dest.file, mode: 'hardlink' };
      if (!code || !LINK_LIMITATION_CODES.has(code)) throw error;
      warn(`cannot hardlink (${code}), copying ${source}`);
      fs.copyFileSync(source, dest.file);
      return { file: dest.file, mode: 'copy' };
    }
    return { file: dest.file, mode: 'hardlink' };
  }

  /**
   * Best-effort Jellyfin visibility. A missing, slow or broken Jellyfin must
   * never undo the import: Jellyfin's own scan will pick the file up later.
   */
  async function announce(item: LibraryItem): Promise<void> {
    if (!jellyfin) return;
    try {
      await jellyfin.refreshLibrary();
      for (let attempt = 1; attempt <= jellyfinTries; attempt += 1) {
        const found = await jellyfin.findMovieByTmdbId(item.tmdbId, item.title);
        if (found) return;
        if (attempt < jellyfinTries) await sleep(jellyfinRetryMs);
      }
      warn(
        `jellyfin has not listed "${item.title}" yet; its own scan will ` +
          'pick it up',
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      warn(`jellyfin refresh failed (${reason}); its own scan will pick it up`);
    }
  }

  async function importDownload(itemId: number): Promise<void> {
    const item = library.get(itemId);
    if (!item) return;
    if (item.mediaState !== 'importing' || !item.downloadPath) return;

    events?.add(itemId, 'import', 'Importing');

    let dest: string;
    try {
      const main = pickMainVideo(listFiles(item.downloadPath));
      if (!main) {
        events?.add(itemId, 'import', 'Import failed: no-video', 'error');
        library.update(itemId, { mediaState: 'failed', error: 'no-video' });
        return;
      }
      const target = targetFor(item, mediaRoot, extensionOf(main.path));
      const linked = linkIntoLibrary(main.path, target);
      dest = linked.file;
      // T17: a basename only — the log is shown in the browser.
      events?.add(
        itemId,
        'import',
        `Imported as ${path.basename(dest)} (${linked.mode})`,
      );
    } catch (error) {
      onError?.(error);
      events?.add(itemId, 'import', 'Import failed: import_failed', 'error');
      library.update(itemId, { mediaState: 'failed', error: 'import_failed' });
      return;
    }

    // The item is playable now; the subtitle job is queued independently
    // (T10) so subtitle work can never block playback.
    const ready = library.update(itemId, {
      filePath: dest,
      mediaState: 'ready',
      mediaReadyAt: Date.now(),
      subtitleState: 'pending',
      error: null,
    });
    events?.add(itemId, 'import', 'Ready to play');
    await announce(ready ?? item);
  }

  async function pollImports(): Promise<void> {
    const items = library
      .list()
      .filter((item) => item.mediaState === 'importing' && item.downloadPath);
    for (const item of items) {
      await importDownload(item.id);
    }
  }

  return { importDownload, pollImports };
}
