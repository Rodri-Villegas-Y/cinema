/**
 * S8 — "look for a better version".
 *
 * The Detail screen used to offer "Download again", which the request route
 * treats as a no-op for a movie that is already `ready` (L53): re-requesting a
 * playable movie never restarted anything. This module answers the question
 * the user actually asked ("I downloaded 720p, is there a 1080p now?") with
 * the same quality policy the first download used.
 *
 * The rule lives in `quality.ts` (`isBetterRelease`): resolution first, then
 * the profile's own source/codec ordering, and nothing is "better" if the
 * only difference is size, seeders or the swarm. Everything else in the flow
 * (search, download while the current file stays playable, the swap, the old
 * torrent) is in the library route, `downloads.ts` and `imports.ts`.
 */

import { pickAutoRelease, type IndexerCandidate } from './indexer.js';
import type { LibraryItem } from './library.js';
import {
  isBetterRelease,
  type QualityOptions,
  type QualityProfile,
} from './quality.js';
import { parseRelease, type ParsedRelease } from './release.js';

/**
 * The release the item was downloaded from, parsed from what the request
 * stored (`selectedTitle` is the raw release name; the quality label is the
 * fallback for rows stored before it was kept). `null` = unknown.
 */
export function currentReleaseOf(
  item: Pick<LibraryItem, 'selectedTitle' | 'selectedQuality'>,
): ParsedRelease | null {
  const text = item.selectedTitle?.trim() || item.selectedQuality?.trim();
  return text ? parseRelease(text) : null;
}

/**
 * The best candidate that is *strictly* better than what the item already
 * has, or `null` when there is nothing to upgrade to. Candidates from the
 * same torrent are excluded even if their name parses better: downloading the
 * file the item already plays is not an upgrade.
 */
/** Info hashes are hex: the same torrent may arrive in either case. */
export function sameInfoHash(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

export function pickUpgrade<T extends IndexerCandidate>(
  candidates: readonly T[],
  item: LibraryItem,
  profile: QualityProfile,
  options: QualityOptions = {},
): T | null {
  const current = currentReleaseOf(item);
  const better = candidates.filter(
    (candidate) =>
      !sameInfoHash(candidate.infoHash, item.selectedInfoHash) &&
      isBetterRelease(candidate.release, current, profile, options),
  );
  // L6: the same preference the first download uses — what the id indexers
  // have wins over a text-only hit with a nicer-looking name, and a text-only
  // hit is taken only when no id-term candidate is better.
  return pickAutoRelease(better, profile, options);
}
