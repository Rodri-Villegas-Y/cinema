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

      // Validate the media path up front: an invalid path must fail before
      // ANY mutation.
      let movieDir: string | null = null;
      if (item.filePath) {
        const resolved = resolveLibraryPath(libraryDir, item.filePath, realpath);
        if (!resolved) throw new RemovalError(400, 'invalid_path');
        movieDir = path.dirname(resolved);
        const mediaMoviesRoot = path.resolve(libraryDir, 'media', 'movies');
        if (!isPathInside(mediaMoviesRoot, movieDir)) {
          throw new RemovalError(400, 'invalid_path');
        }
      }

      // Delete the torrent first: stopping the seed is the primary goal, and a
      // failure aborts cleanly with the media and the row untouched (the row
      // still references the torrent, so a retry can finish the delete).
      if (item.selectedInfoHash) {
        try {
          await torrent.delete(item.selectedInfoHash, true);
        } catch (error) {
          onWarning(
            `cannot delete torrent for item ${itemId}: ${
              error instanceof Error ? error.message : 'unknown error'
            }`,
          );
          throw new RemovalError(502, 'torrent_delete_failed');
        }
      }

      // Delete the media folder (the video plus its sidecar subtitles). The
      // row still carries `filePath`, so a media failure here is retryable.
      if (movieDir) {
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

      library.delete(itemId);
    },
  };
}
