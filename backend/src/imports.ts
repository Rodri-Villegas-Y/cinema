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
import type { LibraryItem, LibraryStore, UpdateItemInput } from './library.js';
import { VIDEO_EXTENSIONS } from './safety.js';
import { createMovieFolderGuard } from './media-folder.js';
import { resolveLibraryPath } from './subtitles.js';
import type { TorrentClient } from './torrent.js';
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
  /**
   * S8: the torrent client, used to drop the old torrent after an upgrade
   * swapped the file. Absent → the old torrent is left to the retention sweep.
   */
  torrent?: TorrentClient;
  /** Injectable for tests; defaults to `fs.realpathSync` (path guard, S8). */
  realpath?: (file: string) => string;
  /** Per-item activity log (T17); absent → nothing is recorded. */
  events?: Events;
  /**
   * Called once a download is imported: deletes what a switch or a stall left
   * behind (`TorrentCleanup.cleanKept`). A failure never affects the item.
   */
  afterReady?: (itemId: number) => Promise<unknown>;
}

export interface Imports {
  importDownload(itemId: number): Promise<void>;
  /**
   * S8: the `importing` step of a better-version download. The new video takes
   * the place of the old one **after** it is in place; the old file, its
   * torrent and nothing else are removed, and the subtitle tracks stay.
   */
  importUpgrade(itemId: number): Promise<void>;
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

/**
 * Every regular file under `root`, recursively, with its size. `root` is
 * qBittorrent's `content_path`, which for a torrent with a single file is the
 * file itself, not a folder.
 */
function listFiles(root: string): FileEntry[] {
  const rootStat = fs.statSync(root);
  if (rootStat.isFile()) return [{ path: root, size: rootStat.size }];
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

/** `target` is `parent` or lies inside it. */
function isInside(parent: string, target: string): boolean {
  const relative = path.relative(parent, target);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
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
  const realpath = options.realpath ?? fs.realpathSync;
  // The movie folder guard (T7/S8): the item's own folder under
  // `media/movies`, checked in both its lexical and its real form, so a
  // symlinked/mounted `LIBRARY_DIR` is accepted while an escape is refused.
  const guard = createMovieFolderGuard(options.libraryDir, realpath);
  const mediaRoot = guard.root;
  const torrent = options.torrent;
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
   * The files of one download. A torrent without a root folder reports
   * `torrents/` itself, which also holds every other download, so only its
   * own file list counts there; `null` when that cannot be determined.
   */
  async function downloadedFiles(
    root: string,
    hash: string | null,
  ): Promise<FileEntry[] | null> {
    const torrentsDir = path.resolve(options.libraryDir, 'torrents');
    if (!isInside(path.resolve(root), torrentsDir)) return listFiles(root);
    if (!torrent || !hash) return null;
    let names: string[];
    try {
      names = (await torrent.files(hash)).map((file) => file.name);
    } catch {
      return null;
    }
    const files = names.map((name) => path.resolve(root, name));
    if (files.length === 0 || !files.every((f) => isInside(torrentsDir, f))) {
      return null;
    }
    // A deselected file is listed but not on disk.
    return files.flatMap((file) => {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      return stat?.isFile() ? [{ path: file, size: stat.size }] : [];
    });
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
      const files = await downloadedFiles(
        item.downloadPath,
        item.selectedInfoHash,
      );
      if (!files) {
        events?.add(itemId, 'import', 'Import failed: files_unknown', 'error');
        library.update(itemId, {
          mediaState: 'failed',
          error: 'files_unknown',
        });
        return;
      }
      const main = pickMainVideo(files);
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
    try {
      await options.afterReady?.(itemId);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      warn(`cleanup of old downloads of item ${itemId} failed: ${reason}`);
    }
  }

  async function pollImports(): Promise<void> {
    const items = library.list();
    const media = items.filter(
      (item) => item.mediaState === 'importing' && item.downloadPath,
    );
    for (const item of media) {
      await importDownload(item.id);
    }
    // S8: a better version is a second, independent import. It never changes
    // `media_state`, so the playable item is untouched until it succeeds.
    const upgrades = items.filter(
      (item) => item.upgradeState === 'importing' && item.upgradeDownloadPath,
    );
    for (const item of upgrades) {
      await importUpgrade(item.id);
    }
  }

  /** The upgrade fields, cleared whatever the outcome (S8). */
  function idleUpgradeFields() {
    return {
      upgradeState: null,
      upgradeTitle: null,
      upgradeInfoHash: null,
      upgradeMagnetUrl: null,
      upgradeQuality: null,
      upgradeDownloadPath: null,
      upgradeManual: false,
    } as const;
  }

  /**
   * Give up on an upgrade without touching what the user can watch: the item
   * stays `ready` with its own file, its own torrent and the quality it had.
   */
  async function giveUpUpgrade(
    item: LibraryItem,
    code: string,
    warning: string,
    keepDownload = false,
  ): Promise<void> {
    // The downloaded copy is useless now (and nothing references it): drop
    // it so it cannot linger in qBittorrent forever.
    if (!keepDownload && torrent && item.upgradeInfoHash) {
      try {
        await torrent.delete(item.upgradeInfoHash, true);
      } catch (error) {
        warn(
          `cannot delete the failed upgrade torrent of item ${item.id}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }
    library.update(item.id, idleUpgradeFields());
    events?.add(item.id, 'import', `Upgrade failed: ${code}`, 'error');
    warn(warning);
  }

  /**
   * S8: swap the video of a `ready` item for the file of its better release.
   *
   * Data safety (risk item 1) shapes every step: the current video path is
   * validated with `resolveLibraryPath` and must sit in a real movie folder
   * under `media/movies` **before** anything is touched; the new file is
   * linked/copied next to it and only then does the old one disappear; when
   * both names are the same the swap is an atomic rename over the old file,
   * so there is never a moment without a playable video. The subtitle tracks
   * are not touched: the item is set back to `pending`, which is what makes
   * the existing pipeline re-validate sync against the new file.
   */
  async function importUpgrade(itemId: number): Promise<void> {
    const item = library.get(itemId);
    if (!item) return;
    if (item.upgradeState !== 'importing' || !item.upgradeDownloadPath) return;

    events?.add(itemId, 'import', 'Importing the better version');

    const folder = item.filePath ? guard.folderOf(item.filePath) : null;
    const oldFile =
      folder && item.filePath
        ? resolveLibraryPath(options.libraryDir, item.filePath, realpath)
        : null;
    if (!folder || !oldFile) {
      await giveUpUpgrade(
        item,
        'invalid_path',
        `cannot upgrade item ${itemId}: its video is not inside media/movies`,
      );
      return;
    }
    // Every file operation below uses the real folder; the item keeps the
    // spelling it already had, so the next upgrade passes the same guard.
    const oldDir = folder.real;
    const storedDir = folder.lexical;

    let dest: string;
    let mode: 'hardlink' | 'copy';
    /** The file this attempt created, so a failure can clean it up again. */
    let created: string | null = null;
    try {
      const files = await downloadedFiles(
        item.upgradeDownloadPath,
        item.upgradeInfoHash,
      );
      if (!files) {
        // Which files are whose is unknown: delete none of them.
        await giveUpUpgrade(
          item,
          'files_unknown',
          `cannot upgrade item ${itemId}: its files are unknown`,
          true,
        );
        return;
      }
      const main = pickMainVideo(files);
      if (!main) {
        await giveUpUpgrade(
          item,
          'no-video',
          `cannot upgrade item ${itemId}: the download has no video file`,
        );
        return;
      }
      const ext = extensionOf(main.path);
      const expected = targetFor(item, mediaRoot, ext);
      // The new file lives in the *same* movie folder as the old one, even if
      // the title changed: a swap must never move the movie.
      dest = path.join(oldDir, path.basename(expected.file));

      // Link beside the target under a unique name, then rename it into place:
      // that single step either replaces the old video (same name) or adds the
      // new one, and it never collides with a leftover of an earlier attempt.
      const base = path.basename(dest, path.extname(dest));
      const staging = path.join(
        oldDir,
        `.${base}.upgrade-${Date.now()}${ext}`,
      );
      const linked = linkIntoLibrary(main.path, { dir: oldDir, file: staging });
      mode = linked.mode;
      created = staging;
      fs.renameSync(staging, dest);
      created = dest;
    } catch (error) {
      onError?.(error);
      // A half-done swap must not leave a second video in the movie folder:
      // remove the file this attempt created (the old one was never touched).
      if (created) {
        try {
          fs.rmSync(created, { force: true });
        } catch {
          /* best effort: the folder still holds the playable old file */
        }
      }
      await giveUpUpgrade(
        item,
        'import_failed',
        `cannot upgrade item ${itemId}: import failed`,
      );
      return;
    }

    // The new release becomes the item's own release; the tracks stay and the
    // subtitle job re-validates them against the new timing (S8).
    const swap: UpdateItemInput = {
      filePath: path.join(storedDir, path.basename(dest)),
      downloadPath: item.upgradeDownloadPath,
      mediaState: 'ready',
      mediaReadyAt: Date.now(),
      subtitleState: 'pending',
      selectedTitle: item.upgradeTitle,
      selectedInfoHash: item.upgradeInfoHash,
      selectedMagnetUrl: item.upgradeMagnetUrl,
      selectedQuality: item.upgradeQuality,
      error: null,
      ...idleUpgradeFields(),
    };
    // Record the new path before the old file goes: a failure would orphan it.
    let swapped: LibraryItem | null;
    try {
      swapped = library.update(itemId, swap);
    } catch (error) {
      onError?.(error);
      // The old file (the item's own path) was never touched: drop the new one.
      try {
        if (dest !== oldFile) fs.rmSync(dest, { force: true });
      } catch {
        /* best effort: the item's own video is still on disk */
      }
      await giveUpUpgrade(item, 'import_failed', `cannot upgrade item ${itemId}`);
      return;
    }

    // Only now, with the new path stored, may the old video go (a failure
    // here is reported and does not undo the upgrade).
    if (dest !== oldFile) {
      try {
        fs.rmSync(oldFile, { force: true });
      } catch (error) {
        onError?.(error);
      }
    }

    events?.add(
      itemId,
      'import',
      `Upgraded as ${path.basename(dest)} (${mode})`,
    );

    // The old torrent goes after a successful swap, never before it.
    if (
      torrent &&
      item.selectedInfoHash &&
      item.selectedInfoHash !== item.upgradeInfoHash
    ) {
      try {
        await torrent.delete(item.selectedInfoHash, true);
        events?.add(itemId, 'import', 'Old torrent removed');
      } catch (error) {
        warn(
          `cannot delete the old torrent of item ${itemId}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }

    await announce(swapped ?? item);
  }

  return { importDownload, importUpgrade, pollImports };
}
