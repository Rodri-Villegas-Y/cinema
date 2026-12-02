/**
 * Where a movie's own files may live: its folder under
 * `<LIBRARY_DIR>/media/movies`, seen in **both** representations.
 *
 * The reference deployment can serve `LIBRARY_DIR` through a mount or a
 * symlink, where the stored path and its `realpath` differ. A lexical-only
 * check is fooled by a link inside the library that points elsewhere, and a
 * realpath-only check rejects everything when the root itself is a link, so
 * both are needed. Removal (T7, S7) and the upgrade swap (S8) compare exactly
 * the same thing, which is why they share this module.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isPathInside, resolveLibraryPath } from './subtitles.js';

/** A stored video path in the two representations the guard compares. */
export interface MovieFolder {
  /** The folder as the configured `LIBRARY_DIR` spells it. */
  lexical: string;
  /** The same folder through `realpath`. */
  real: string;
}

export interface MovieFolderGuard {
  /** `<LIBRARY_DIR>/media/movies`, lexically resolved: where media is written. */
  root: string;
  /** The same root through `realpath`; falls back to `root` when unavailable. */
  realRoot(): string;
  /**
   * The folder of `filePath`, or `null` when it does not sit inside a real
   * movie folder: an escape out of the library, `media/movies` itself, a link
   * pointing outside, or a path the guard cannot confirm.
   */
  folderOf(filePath: string): MovieFolder | null;
}

export function createMovieFolderGuard(
  libraryDir: string,
  realpath: (file: string) => string = fs.realpathSync,
): MovieFolderGuard {
  const root = path.resolve(libraryDir, 'media', 'movies');
  const libraryRoot = path.resolve(libraryDir);

  function realRoot(): string {
    try {
      return realpath(root);
    } catch {
      // Not created yet (or unreadable): the lexical anchor is all there is.
      return root;
    }
  }

  function folderOf(filePath: string): MovieFolder | null {
    const lexicalFile = path.resolve(filePath);
    if (!isPathInside(libraryRoot, lexicalFile)) return null;
    const lexical = path.dirname(lexicalFile);
    // The lexical check is what rejects `..` and a loose file sitting in
    // `media/movies` itself; the realpath check rejects an in-library link.
    if (!isPathInside(root, lexical)) return null;
    const resolved = resolveLibraryPath(libraryDir, filePath, realpath);
    if (!resolved) return null;
    const real = path.dirname(resolved);
    if (!isPathInside(realRoot(), real)) return null;
    return { lexical, real };
  }

  return { root, realRoot, folderOf };
}
