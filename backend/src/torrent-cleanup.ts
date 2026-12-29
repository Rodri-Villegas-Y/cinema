/**
 * Orphan torrent cleanup (odd/tasks/orphan-torrent-cleanup.md).
 *
 * Finds the top-level entries of `LIBRARY_DIR/torrents` that nothing needs and,
 * only when the user confirms them by name, deletes them. It deletes user
 * files, so every doubt is resolved towards keeping:
 *
 * - a failed lookup means nothing (more) is deleted (S3);
 * - names are only deleted while a fresh inspection still calls them orphans;
 * - nothing outside `torrents/<entry>` is removed and no symlink is followed.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CATEGORY, toBackendPath, topEntry } from './downloads.js';
import {
  itemHashes,
  parseKeptEntries,
  parsePreviousReleases,
  UNKNOWN_ENTRY,
  type LibraryItem,
  type LibraryStore,
} from './library.js';
import { resolveLibraryPath } from './subtitles.js';
import type { QbtTorrentInfo, TorrentClient } from './torrent.js';

export interface OrphanEntry {
  name: string;
  bytes: number;
  /** An unneeded torrent still in qBittorrent uses it. */
  active: boolean;
}

export interface OrphanReport {
  orphans: OrphanEntry[];
  /** What deleting them frees: files with other hard links do not count. */
  reclaimableBytes: number;
  /** Titles of items whose kept partial data could not be located. */
  unresolvedPartials: string[];
}

export interface CleanResult {
  deleted: string[];
  failed: string[];
  freedBytes: number;
}

/** qBittorrent or the library could not be read: nothing is deleted. */
export class CleanupUnavailableError extends Error {
  constructor(cause: unknown) {
    super('unavailable', { cause });
    this.name = 'CleanupUnavailableError';
  }
}

export interface TorrentCleanupOptions {
  library: Pick<LibraryStore, 'list' | 'get' | 'update'>;
  torrent: Pick<TorrentClient, 'info' | 'files' | 'delete'>;
  /** Hashes of the live download sessions (`Downloads.sessionHashes`). */
  sessionHashes: () => string[];
  libraryDir: string;
  /** Where qBittorrent saves torrents, in its own view (e.g. /downloads). */
  savePath: string;
  /** Its size cache is dropped after a deletion (S6). */
  storage?: { invalidate(): void };
  onWarning?: (message: string) => void;
}

export interface TorrentCleanup {
  preview(): Promise<OrphanReport>;
  clean(names: string[]): Promise<CleanResult>;
  /**
   * Delete what a `ready` item's `kept_entries` name and nothing needs, then
   * clear the column. What cannot be deleted stays an ordinary orphan.
   */
  cleanKept(itemId: number): Promise<void>;
}

interface Inspection {
  /** Orphan name → hashes of the unneeded torrents that use it. */
  orphans: Map<string, string[]>;
  unresolvedPartials: string[];
  /** What was needed, to notice a download that started afterwards. */
  needed: Set<string>;
}

interface Placement {
  info: QbtTorrentInfo;
  /** Entries the torrent uses (S2.1). */
  uses: string[];
  /** Further entries that protect it when it is needed. */
  guards: string[];
}

const VIDEO_EXTENSION = /\.(mkv|mp4|avi|m4v|mov|wmv|ts|m2ts|webm|mpg|mpeg)$/i;

/**
 * How two entry names are compared. Case is ignored because the library may
 * sit on a case-insensitive volume; that can only protect more.
 */
function keyOf(name: string): string {
  return useKeyOf(name).toLowerCase();
}

/**
 * How an entry is matched to the unneeded torrents removed along with it.
 * Case counts: a torrent of another entry must stay.
 */
function useKeyOf(name: string): string {
  return name.replace(/\.!qB$/i, '').normalize('NFC');
}

/** Lower case, runs of non-alphanumerics collapsed (S2.3). */
function normaliseTitle(value: string): string {
  return value
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

function titleKeys(entry: string): string[] {
  const name = entry.replace(/\.!qB$/i, '');
  // A single-file torrent's entry carries an extension its title does not.
  return [normaliseTitle(name), normaliseTitle(name.replace(VIDEO_EXTENSION, ''))];
}

export function createTorrentCleanup(
  options: TorrentCleanupOptions,
): TorrentCleanup {
  const { library, torrent, savePath } = options;
  const libraryDir = options.libraryDir;
  const torrentsDir = path.join(libraryDir, 'torrents');
  const onWarning = options.onWarning ?? (() => {});

  function entryOf(backendPath: string): string | null {
    return topEntry(torrentsDir, backendPath);
  }

  function entryOfQbt(qbtPath: string): string | null {
    return qbtPath
      ? entryOf(toBackendPath(qbtPath, savePath, torrentsDir))
      : null;
  }

  /**
   * The real torrents directory, or `null` when there is none or it is not
   * where it claims to be (a link to `media/`, or out of the library).
   */
  function realTorrentsDir(): string | null {
    try {
      const expected = path.join(fs.realpathSync(libraryDir), 'torrents');
      return fs.realpathSync(torrentsDir) === expected ? expected : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async function placementOf(info: QbtTorrentInfo): Promise<Placement> {
    const contentPath = info.content_path.replace(/\/+$/, '');
    const entry = entryOfQbt(contentPath);
    if (entry) return { info, uses: [entry], guards: [] };

    const unplaced =
      contentPath === '' || contentPath === savePath.replace(/\/+$/, '');
    const saveEntry = entryOfQbt(info.save_path);
    const files = await torrent.files(info.hash);
    const found = saveEntry
      ? [saveEntry]
      : [...files.map((file) => file.name.split('/')[0]), info.name].filter(
          Boolean,
        );
    return {
      info,
      // Data stored somewhere else uses no entry, but while it is needed a
      // same-named entry is still kept: the path mapping may be wrong.
      uses: unplaced ? found : [],
      guards: unplaced ? [] : found,
    };
  }

  /** Hashes of everything the library or a live session needs right now. */
  function neededHashes(items: LibraryItem[]): Set<string> {
    const needed = new Set<string>();
    const need = (hash: string | null): void => {
      if (hash) needed.add(hash.toLowerCase());
    };
    for (const hash of options.sessionHashes()) need(hash);
    for (const item of items) {
      for (const hash of itemHashes(item)) need(hash);
    }
    return needed;
  }

  /** A download started after `inspection` was made. */
  function startedSince(inspection: Inspection): boolean {
    const items = library.list({ includeArchived: true });
    return [...neededHashes(items)].some((h) => !inspection.needed.has(h));
  }

  async function inspect(): Promise<Inspection> {
    // The directory is read before qBittorrent is asked, so a download that
    // starts meanwhile is never listed.
    const real = realTorrentsDir();
    const dirents = real
      ? await fs.promises.readdir(torrentsDir, { withFileTypes: true })
      : [];
    const placements: Placement[] = [];
    for (const info of await torrent.info()) {
      placements.push(await placementOf(info));
    }

    // Read after every await: whatever a listed torrent belongs to by now
    // is already recorded.
    const items = library.list({ includeArchived: true });
    const needed = neededHashes(items);

    const protectedKeys = new Set<string>();
    const protect = (name: string | null): void => {
      if (name) protectedKeys.add(keyOf(name));
    };
    const users = new Map<string, string[]>();
    const inQbt = new Set<string>();
    for (const { info, uses, guards } of placements) {
      const hash = info.hash.toLowerCase();
      inQbt.add(hash);
      if (needed.has(hash) || info.category !== CATEGORY) {
        for (const name of [...uses, ...guards]) protect(name);
        // qBittorrent's store for the pieces of files that were not selected.
        protect(`.${hash}.parts`);
        continue;
      }
      for (const key of new Set(uses.map(useKeyOf))) {
        const list = users.get(key) ?? [];
        list.push(info.hash);
        users.set(key, list);
      }
    }
    for (const hash of needed) protect(`.${hash}.parts`);

    const names = dirents.map((dirent) => dirent.name);
    /** Protect what is named like a release; returns how many matched. */
    const protectTitle = (release: string | null): number => {
      const title = normaliseTitle(release ?? '');
      if (!title) return 0;
      const matches = names.filter((name) => titleKeys(name).includes(title));
      matches.forEach(protect);
      return matches.length;
    };
    const present = (hash: string | null): boolean =>
      Boolean(hash) && inQbt.has((hash as string).toLowerCase());

    const unresolved = new Set<string>();
    for (const item of items) {
      for (const stored of [item.downloadPath, item.upgradeDownloadPath]) {
        if (stored) protect(entryOf(stored));
      }
      if (item.mediaState === 'ready') continue;
      for (const entry of parseKeptEntries(item.keptEntries)) {
        if (entry === UNKNOWN_ENTRY) unresolved.add(item.title);
        else protect(entry);
      }
      if (!present(item.selectedInfoHash)) protectTitle(item.selectedTitle);
      if (!item.partialTitle && !item.partialInfoHash) continue;
      // Rows from before `kept_entries` only have the title to go by.
      if (
        protectTitle(item.partialTitle) === 0 &&
        item.keptEntries === null &&
        !present(item.partialInfoHash)
      ) {
        unresolved.add(item.title);
      }
    }

    // What a link inside torrents/ points at is in use under another name.
    for (const dirent of dirents) {
      if (!dirent.isSymbolicLink()) continue;
      try {
        const target = fs.realpathSync(path.join(torrentsDir, dirent.name));
        protect(topEntry(real as string, target));
      } catch {
        /* a broken link points at nothing */
      }
    }

    const orphans = new Map<string, string[]>();
    for (const dirent of dirents) {
      // Links are never listed, so never deleted nor followed (S5).
      if (dirent.isSymbolicLink()) continue;
      if (protectedKeys.has(keyOf(dirent.name))) continue;
      orphans.set(dirent.name, users.get(useKeyOf(dirent.name)) ?? []);
    }
    return { orphans, unresolvedPartials: [...unresolved], needed };
  }

  /** Why something failed, without the paths or URLs of the message. */
  function causeOf(error: unknown): string {
    const { code, cause, status, name } = (error ?? {}) as {
      code?: unknown;
      cause?: { code?: unknown };
      status?: unknown;
      name?: unknown;
    };
    if (typeof code === 'string') return code;
    if (typeof cause?.code === 'string') return cause.code;
    if (typeof status === 'number' && status > 0) return `status ${status}`;
    return typeof name === 'string' ? name : 'error';
  }

  async function lookup(): Promise<Inspection> {
    try {
      return await inspect();
    } catch (error) {
      onWarning(`cleanup lookup failed: ${causeOf(error)}`);
      throw new CleanupUnavailableError(error);
    }
  }

  /** Total and reclaimable size of an entry; links are not followed. */
  async function measure(
    target: string,
  ): Promise<{ bytes: number; reclaimable: number }> {
    const total = { bytes: 0, reclaimable: 0 };
    const stack = [target];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      try {
        const stats = await fs.promises.lstat(current);
        if (stats.isDirectory()) {
          for (const name of await fs.promises.readdir(current)) {
            stack.push(path.join(current, name));
          }
        } else if (stats.isFile()) {
          total.bytes += stats.size;
          if (stats.nlink <= 1) total.reclaimable += stats.size;
        }
      } catch {
        // Gone or unreadable mid-walk: it just does not count.
      }
    }
    return total;
  }

  async function preview(): Promise<OrphanReport> {
    const { orphans, unresolvedPartials } = await lookup();
    const entries: OrphanEntry[] = [];
    let reclaimableBytes = 0;
    for (const [name, hashes] of orphans) {
      const size = await measure(path.join(torrentsDir, name));
      reclaimableBytes += size.reclaimable;
      entries.push({ name, bytes: size.bytes, active: hashes.length > 0 });
    }
    entries.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
    return { orphans: entries, reclaimableBytes, unresolvedPartials };
  }

  /** The path to remove for an entry, only if it is exactly that entry. */
  function targetOf(name: string): string | null {
    const real = realTorrentsDir();
    if (!real) return null;
    const lexical = path.join(torrentsDir, name);
    if (fs.lstatSync(lexical).isSymbolicLink()) return null;
    const resolved = resolveLibraryPath(libraryDir, lexical);
    return resolved === path.join(real, name) ? resolved : null;
  }

  /**
   * Delete one orphan of `inspection`. The entry is renamed before it is
   * deleted, so a download that starts meanwhile creates a fresh one.
   */
  async function remove(
    name: string,
    inspection: Inspection,
  ): Promise<boolean> {
    try {
      // Without files: nothing is lost if a later step fails.
      for (const hash of inspection.orphans.get(name) ?? []) {
        await torrent.delete(hash, false);
      }
      // No await from here to the rename: nothing can start in between.
      if (startedSince(inspection)) return false;
      const target = targetOf(name);
      if (!target) return false;
      const doomed = path.join(path.dirname(target), `.cleanup-${randomUUID()}`);
      fs.renameSync(target, doomed);
      try {
        await fs.promises.rm(doomed, { recursive: true, force: true });
      } catch (error) {
        if (!fs.lstatSync(target, { throwIfNoEntry: false })) {
          fs.renameSync(doomed, target);
        }
        throw error;
      }
      return true;
    } catch (error) {
      onWarning(`cannot delete the orphan "${name}": ${causeOf(error)}`);
      return false;
    }
  }

  async function clean(names: string[]): Promise<CleanResult> {
    const first = await lookup();
    const result: CleanResult = { deleted: [], failed: [], freedBytes: 0 };
    let unavailable = false;
    let attempted = false;
    for (const name of new Set(names)) {
      if (unavailable || !first.orphans.has(name)) {
        result.failed.push(name);
        continue;
      }
      // Measuring takes a while: what is needed is read again after it.
      const size = await measure(path.join(torrentsDir, name));
      let current: Inspection;
      try {
        current = await lookup();
      } catch (error) {
        // Nothing was touched yet: the whole request fails (S3).
        if (!attempted) throw error;
        unavailable = true;
        result.failed.push(name);
        continue;
      }
      if (!current.orphans.has(name)) {
        result.failed.push(name);
        continue;
      }
      attempted = true;
      if (await remove(name, current)) {
        result.deleted.push(name);
        result.freedBytes += size.reclaimable;
      } else {
        result.failed.push(name);
      }
    }
    if (attempted) options.storage?.invalidate();
    return result;
  }

  /**
   * Remove the paused torrents of releases a `ready` movie was switched from,
   * without files: their entries go through `clean`.
   */
  async function removePrevious(hashes: string[]): Promise<void> {
    for (const hash of hashes) {
      try {
        const [info] = await torrent.info(hash);
        if (info?.category !== CATEGORY) continue;
        // Read after the await: somebody may need it by now.
        const items = library.list({ includeArchived: true });
        if (neededHashes(items).has(hash.toLowerCase())) continue;
        await torrent.delete(hash, false);
      } catch (error) {
        onWarning(`cannot remove a previous torrent: ${causeOf(error)}`);
      }
    }
  }

  async function cleanKept(itemId: number): Promise<void> {
    const item = library.get(itemId);
    if (item?.mediaState !== 'ready') return;
    if (item.keptEntries === null && item.previousReleases === null) return;
    // An unreadable column throws here and is left as it is.
    const previous = parsePreviousReleases(item.previousReleases);
    const kept = new Set(
      parseKeptEntries(item.keptEntries)
        .filter((entry) => entry !== UNKNOWN_ENTRY)
        .map(useKeyOf),
    );
    try {
      // Nothing at all is removed when a lookup fails.
      await lookup();
      await removePrevious(previous.map((release) => release.hash));
      if (kept.size === 0) return;
      const { orphans } = await lookup();
      const names = [...orphans.keys()].filter((n) => kept.has(useKeyOf(n)));
      if (names.length === 0) return;
      const { failed } = await clean(names);
      if (failed.length > 0) {
        onWarning(`cleanup of item ${itemId} left ${failed.length} entries`);
      }
    } finally {
      if (library.get(itemId)?.mediaState === 'ready') {
        library.update(itemId, { keptEntries: null, previousReleases: null });
      }
    }
  }

  return { preview, clean, cleanKept };
}
