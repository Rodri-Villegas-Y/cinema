/**
 * The release picker's data (S1): every candidate the indexers found for one
 * movie, best first, with the automatic pick flagged.
 *
 * This is the read side of `GET /api/library/releases`. It deliberately keeps
 * the releases the quality profile would never pick — the user decides, that
 * is the whole point of the screen — but marks them so the UI can say why.
 *
 * Nothing here is downloadable state: the listing only carries what the
 * browser needs to *choose*, and the backend resolves the magnet itself from
 * the chosen id (the indexer link carries the Prowlarr api key and never
 * leaves the server).
 */

import type { IndexerCandidate } from './indexer.js';
import {
  pickRelease,
  score,
  type QualityOptions,
  type QualityProfile,
} from './quality.js';

/** One row of the picker, ready to render. */
export interface ReleaseOption {
  /**
   * Opaque id of the release: its lowercase info hash. `null` when the
   * indexer sent none, in which case the row is not selectable (nothing to
   * send back and no hash for qBittorrent to match).
   */
  id: string | null;
  /** The release name as the indexer reported it. */
  name: string;
  resolution: string | null;
  source: string | null;
  codec: string | null;
  bitDepth: number | null;
  audio: string | null;
  /** Total size in bytes. */
  sizeBytes: number;
  seeders: number;
  leechers: number;
  /** Readable language labels read from the name (`Korean`, `Multi`…). */
  languages: string[];
  /** The release the automatic pick (`pickRelease`) would download. */
  recommended: boolean;
  /** False when the always-reject rules drop it for every profile. */
  eligible: boolean;
  /** Why it is not eligible, or `null`. */
  rejectedReason: string | null;
}

/** Score of a candidate for the profile the user is looking at. */
function profileScore(
  candidate: IndexerCandidate,
  profile: QualityProfile,
  options: QualityOptions,
): number {
  const value = score(candidate, profile, options);
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

/**
 * Build the listing for one search.
 *
 * Ordering is the profile's own ranking (rejected releases last), which is the
 * same order the automatic pick walks — so "first row" and "what Download
 * takes" agree. Duplicated info hashes are collapsed (the same torrent found
 * on two indexers is one choice, and the radio group is keyed by id), keeping
 * the best ranked copy.
 */
export function buildReleaseOptions(
  candidates: readonly IndexerCandidate[],
  profile: QualityProfile,
  options: QualityOptions = {},
): ReleaseOption[] {
  // The recommendation is computed on the candidates as the request flow sees
  // them (indexer order), so it is the release Download itself would take.
  const recommended = pickRelease(candidates, profile, options);

  const ordered = [...candidates].sort((a, b) => {
    const left = profileScore(a, profile, options);
    const right = profileScore(b, profile, options);
    if (left === right) return 0;
    return left > right ? -1 : 1;
  });

  const seen = new Set<string>();
  const releases: ReleaseOption[] = [];
  for (const candidate of ordered) {
    const { release } = candidate;
    if (candidate.infoHash !== null) {
      if (seen.has(candidate.infoHash)) continue;
      seen.add(candidate.infoHash);
    }
    releases.push({
      id: candidate.infoHash,
      name: candidate.title,
      resolution: release.resolution ?? null,
      source: release.source ?? null,
      codec: release.codec ?? null,
      bitDepth: release.bitDepth ?? null,
      audio: release.audio ?? null,
      sizeBytes: candidate.size,
      seeders: candidate.seeders,
      leechers: candidate.leechers,
      languages: [...release.languages],
      recommended: candidate === recommended,
      eligible: candidate.rejectedReason === null,
      rejectedReason: candidate.rejectedReason,
    });
  }
  return releases;
}

/** The body of `GET /api/library/releases`. */
export interface ReleaseList {
  releases: ReleaseOption[];
}
