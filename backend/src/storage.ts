/**
 * Storage service (T15, L45) — disk usage of the library volume plus the
 * minimum-free-space guard.
 *
 * `fs.statfs` reads the filesystem the library lives on (a Docker Desktop
 * bind mount reports the host volume); the per-directory sizes of `media/`
 * and `torrents/` are a recursive walk that is cached for a minute, because
 * walking a multi-terabyte bind mount on every request would be slow.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { SettingsStore } from './settings.js';

/** One `fs.statfs`-shaped answer (injectable for tests). */
export interface StatfsInfo {
  bsize: number;
  blocks: number;
  bfree: number;
}

export interface DiskUsage {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  mediaBytes: number;
  torrentsBytes: number;
}

export interface StorageOptions {
  /** Root of torrents/ and media/ (`LIBRARY_DIR`). */
  libraryDir: string;
  settings: SettingsStore;
  /** `.env` default for the free-space guard, overridden by `min_free_gb`. */
  minFreeGbDefault: number;
  /** Injectable for tests; defaults to `fs.statfsSync`. */
  statfs?: (dir: string) => StatfsInfo;
  now?: () => number;
}

export interface Storage {
  diskUsage(): Promise<DiskUsage>;
  /** Forget the cached directory sizes, after files were deleted. */
  invalidate(): void;
  /** Effective minimum free space, in GiB (settings override the env). */
  minFreeGb(): number;
  /** True when the volume has at least `minFreeGb` free. */
  hasFreeSpace(): Promise<boolean>;
}

const GIB = 1024 ** 3;
/** The recursive size walk is expensive on a bind mount; cache it. */
const DIR_SIZE_TTL_MS = 60_000;
const MIN_FREE_KEY = 'min_free_gb';

async function directorySize(root: string): Promise<number> {
  let total = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          total += (await fs.promises.stat(full)).size;
        } catch {
          // A file deleted mid-walk: skip it.
        }
      }
    }
  }
  return total;
}

export function createStorage(options: StorageOptions): Storage {
  const libraryDir = options.libraryDir;
  const settings = options.settings;
  const statfs = options.statfs ?? ((dir: string) => fs.statfsSync(dir));
  const now = options.now ?? (() => Date.now());

  let cached: { at: number; mediaBytes: number; torrentsBytes: number } | null =
    null;
  /** Bumped by `invalidate`: a walk that started before is not cached. */
  let generation = 0;

  async function sizes(): Promise<{ mediaBytes: number; torrentsBytes: number }> {
    if (cached && now() - cached.at < DIR_SIZE_TTL_MS) return cached;
    const started = generation;
    const [mediaBytes, torrentsBytes] = await Promise.all([
      directorySize(path.join(libraryDir, 'media')),
      directorySize(path.join(libraryDir, 'torrents')),
    ]);
    const measured = { at: now(), mediaBytes, torrentsBytes };
    if (started === generation) cached = measured;
    return measured;
  }

  function minFreeGb(): number {
    const stored = settings.get(MIN_FREE_KEY);
    if (stored !== null) {
      const value = Number(stored);
      if (Number.isFinite(value) && value >= 0) return value;
    }
    return options.minFreeGbDefault;
  }

  async function diskUsage(): Promise<DiskUsage> {
    const info = statfs(libraryDir);
    const totalBytes = info.bsize * info.blocks;
    const freeBytes = info.bsize * info.bfree;
    const { mediaBytes, torrentsBytes } = await sizes();
    return {
      totalBytes,
      freeBytes,
      usedBytes: totalBytes - freeBytes,
      mediaBytes,
      torrentsBytes,
    };
  }

  async function hasFreeSpace(): Promise<boolean> {
    const usage = await diskUsage();
    return usage.freeBytes >= minFreeGb() * GIB;
  }

  function invalidate(): void {
    generation += 1;
    cached = null;
  }

  return { diskUsage, invalidate, minFreeGb, hasFreeSpace };
}
