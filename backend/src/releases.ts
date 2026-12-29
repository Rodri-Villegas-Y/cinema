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

import { pickAutoRelease, type IndexerCandidate } from './indexer.js';
import type { PreviousRelease } from './library.js';
import { parseRelease } from './release.js';
import {
  score,
  type QualityOptions,
  type QualityProfile,
} from './quality.js';
import { sameInfoHash } from './upgrade.js';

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
  /**
   * The indexer Prowlarr reports the release from (T1/S1), e.g. `YTS` or
   * `The Pirate Bay`; `null` when the payload carries none. It is the only
   * thing about the source the picker shows — never the proxy url or a key.
   */
  indexer: string | null;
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
  /**
   * S1 (T2): the release the item's file on disk came from, so the picker of
   * a playable movie can mark it "Current" and refuse to download it again.
   */
  current: boolean;
  /** False when the always-reject rules drop it for every profile. */
  eligible: boolean;
  /** Why it is not eligible, or `null`. */
  rejectedReason: string | null;
  /** Set on a release this movie was switched away from. */
  previous?: boolean;
  /** 0..1, how much of a previous release was downloaded. */
  fraction?: number;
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
  currentInfoHash: string | null = null,
): ReleaseOption[] {
  // The recommendation is computed on the candidates as the request flow sees
  // them (indexer order), with the same rule (`pickAutoRelease`, L6), so it is
  // the release Download itself would take — not just the best-scoring row.
  const recommended = pickAutoRelease(candidates, profile, options);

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
      indexer: candidate.indexer,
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
      current: sameInfoHash(candidate.infoHash, currentInfoHash),
      eligible: candidate.rejectedReason === null,
      rejectedReason: candidate.rejectedReason,
    });
  }
  return releases;
}

/** A remembered release as a candidate, for one no indexer lists. */
export function previousCandidate(
  previous: PreviousRelease,
): IndexerCandidate {
  return {
    title: previous.title,
    found: 'id',
    size: 0,
    seeders: 0,
    leechers: 0,
    protocol: 'torrent',
    downloadUrl: null,
    magnetUrl: null,
    infoHash: previous.hash,
    indexer: null,
    release: parseRelease(previous.title),
    score: 0,
    rejectedReason: null,
  };
}

/**
 * The listing with the previous releases first, merged by hash with the rows
 * the indexers returned and added when none did.
 */
export function withPrevious(
  releases: ReleaseOption[],
  previous: readonly PreviousRelease[],
  profile: QualityProfile,
): ReleaseOption[] {
  const first = previous.map((known) => {
    const listed = releases.find((r) => sameInfoHash(r.id, known.hash));
    const row =
      listed ?? buildReleaseOptions([previousCandidate(known)], profile)[0];
    return {
      ...row,
      recommended: listed?.recommended ?? false,
      eligible: listed?.eligible ?? true,
      rejectedReason: listed?.rejectedReason ?? null,
      previous: true,
      fraction: known.fraction,
    };
  });
  return [
    ...first,
    ...releases.filter(
      (r) => !previous.some((known) => sameInfoHash(r.id, known.hash)),
    ),
  ];
}

/**
 * The release a client chose, by the only handle it has: the opaque id (an
 * info hash). The magnet is never sent by the browser, so every route that
 * accepts a choice resolves it here from its own indexer search (S1, T2).
 */
export function findReleaseById(
  candidates: readonly IndexerCandidate[],
  releaseId: string,
): IndexerCandidate | null {
  const wanted = releaseId.trim().toLowerCase();
  if (!wanted) return null;
  return (
    candidates.find(
      (candidate) => candidate.infoHash?.toLowerCase() === wanted,
    ) ?? null
  );
}

/** The body of `GET /api/library/releases`. */
export interface ReleaseList {
  releases: ReleaseOption[];
}
