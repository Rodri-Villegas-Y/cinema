/**
 * Item removal (T15, L45) — the manual "delete item" action. It removes the
 * imported media (the video file plus its sidecar subtitles, by deleting the
 * whole movie folder), the torrent (and its `torrents/` files), and the item
 * row (whose subtitle tracks cascade).
 *
 * This is the destructive path (risk item 1), so the media deletion is
 * guarded: the file must resolve inside `LIBRARY_DIR`, and the folder to
 * delete must be a strict sub-folder of `<LIBRARY_DIR>/media/movies` — never
 * the library root, `media/`, or `torrents/`. A media deletion failure aborts
 * without removing the row; a torrent deletion failure is best-effort (the
 * retention sweep cleans the torrent later) and the row is still removed.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { LibraryStore } from './library.js';
import { isPathInside, resolveLibraryPath } from './subtitles.js';
import type { TorrentClient } from './torrent.js';

export class RemovalError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'RemovalError';
  }
}

export interface RemovalOptions {
  library: LibraryStore;
  torrent: TorrentClient;
  libraryDir: string;
  /** Injectable for tests; defaults to `fs.realpathSync`. */
  realpath?: (file: string) => string;
  onWarning?: (message: string) => void;
}

export interface Removal {
  remove(itemId: number): Promise<void>;
}

export function createRemoval(options: RemovalOptions): Removal {
  const { library, torrent, libraryDir } = options;
  const realpath = options.realpath ?? fs.realpathSync;
  const onWarning = options.onWarning ?? (() => {});

  return {
    async remove(itemId: number): Promise<void> {
      const item = library.get(itemId);
      if (!item) throw new RemovalError(404, 'not_found');

      if (item.filePath) {
        const resolved = resolveLibraryPath(libraryDir, item.filePath, realpath);
        if (!resolved) throw new RemovalError(400, 'invalid_path');

        // The movie folder is the video's parent; delete it whole (video +
        // sidecars), but only when it is a strict sub-folder of media/movies.
        const movieDir = path.dirname(resolved);
        const mediaMoviesRoot = path.resolve(libraryDir, 'media', 'movies');
        if (!isPathInside(mediaMoviesRoot, movieDir)) {
          throw new RemovalError(400, 'invalid_path');
        }
        try {
          fs.rmSync(movieDir, { recursive: true, force: true });
        } catch (error) {
          onWarning(
            `cannot delete media for item ${itemId}: ${
              error instanceof Error ? error.message : 'unknown error'
            }`,
          );
          throw new RemovalError(500, 'delete_failed');
        }
      }

      // The torrent is independent of the row: a purge failure must not keep
      // the item around, and the retention sweep purges it later.
      if (item.selectedInfoHash) {
        try {
          await torrent.delete(item.selectedInfoHash, true);
        } catch (error) {
          onWarning(
            `cannot delete torrent for item ${itemId}: ${
              error instanceof Error ? error.message : 'unknown error'
            }`,
          );
        }
      }

      library.delete(itemId);
    },
  };
}
