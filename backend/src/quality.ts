/**
 * Quality profiles: the "which release do I actually download" policy.
 *
 * Pure functions over parsed releases, so the indexer, the routes and (later)
 * the torrent service all take the same decision. `score` is comparable: the
 * higher the number the better the release, and `Number.NEGATIVE_INFINITY`
 * means "never" (always-reject rules).
 */

import type { ParsedRelease, ReleaseSource, Resolution } from './release.js';

export const QUALITY_PROFILES = ['auto', 'max', 'minimal', 'manual'] as const;

export type QualityProfile = (typeof QUALITY_PROFILES)[number];

/** Anything the profiles can rank: a release plus its swarm/size facts. */
export interface ScoreableRelease {
  release: ParsedRelease;
  /** Total size in bytes. */
  size: number;
  seeders: number;
}

export interface QualityOptions {
  /**
   * `true` on hosts without a hardware transcoder (the safe CPU-only
   * default): HEVC then forces a software transcode, so penalize it.
   */
  preferH264?: boolean;
}

const GB = 1024 ** 3;

/** Size caps per resolution — a bigger file is a penalty, not a gain. */
export const SIZE_CAPS: Record<Resolution, number> = {
  '2160p': 20 * GB,
  '1080p': 8 * GB,
  '720p': 4 * GB,
  '480p': 2 * GB,
};

/** Why a source is never downloaded, phrased for the UI (S1). */
const REJECTED_SOURCES: Partial<Record<ReleaseSource, string>> = {
  CAM: 'CAM release',
  TS: 'Telesync release',
  TC: 'Telecine release',
  SCR: 'Screener release',
};

/**
 * Why the always-reject rules drop this release, or `null` when they keep it.
 *
 * The release picker (S1) lists the rejected ones too, so the user can decide
 * anyway; this is the reason it shows there. `undefined` is not used as the
 * "fine" answer so a caller can never conflate it with "no opinion".
 */
export function rejectionReason(release: ParsedRelease): string | null {
  if (release.source) {
    const reason = REJECTED_SOURCES[release.source];
    if (reason) return reason;
  }
  if (release.codec === 'H.264' && release.bitDepth === 10) {
    return 'H.264 10-bit is not playable';
  }
  return null;
}

/**
 * Always-reject: cams/telesyncs/screeners are unusable fakes, and H.264
 * 10-bit (Hi10P) cannot be decoded by any browser.
 */
export function isRejected(release: ParsedRelease): boolean {
  return rejectionReason(release) !== null;
}

const AUTO_RESOLUTION: Record<Resolution, number> = {
  '1080p': 600,
  '2160p': 450,
  '720p': 300,
  '480p': 100,
};

const AUTO_SOURCE: Record<ReleaseSource, number> = {
  'WEB-DL': 200,
  BluRay: 150,
  BDRip: 120,
  WEBRip: 100,
  HDTV: 50,
  CAM: -1000,
  TS: -1000,
  TC: -1000,
  SCR: -1000,
};

const MAX_RESOLUTION: Record<Resolution, number> = {
  '2160p': 4000,
  '1080p': 3000,
  '720p': 1500,
  '480p': 500,
};

const MAX_SOURCE: Record<ReleaseSource, number> = {
  BluRay: 300,
  'WEB-DL': 250,
  BDRip: 200,
  WEBRip: 120,
  HDTV: 60,
  CAM: -1000,
  TS: -1000,
  TC: -1000,
  SCR: -1000,
};

/**
 * Swarm health: a release nobody seeds is not downloadable, so it must lose
 * against a healthy one. Also used as the tiebreak between equal releases.
 */
function health(seeders: number): number {
  if (!Number.isFinite(seeders) || seeders < 1) return -500;
  const capped = Math.min(seeders, 50) * 0.4;
  return seeders >= 5 ? capped + 10 : capped;
}

function autoScore(
  candidate: ScoreableRelease,
  options: QualityOptions,
): number {
  const { release } = candidate;
  let value = 0;

  value += release.resolution ? AUTO_RESOLUTION[release.resolution] : 150;
  value += release.source ? AUTO_SOURCE[release.source] : 0;

  if (release.codec === 'H.264') {
    value += 120;
  } else if (release.codec === 'H.265') {
    // HEVC needs a transcode without GPU support: avoid it by default.
    value += options.preferH264 ? -260 : 60;
  } else if (release.codec === 'AV1') {
    value += options.preferH264 ? -80 : 40;
  }

  switch (release.audio) {
    case 'AAC':
    case 'AC3':
    case 'E-AC3':
      value += 40;
      break;
    case 'DTS':
      value -= 20;
      break;
    case 'Atmos':
      value -= 25;
      break;
    case 'TrueHD':
      value -= 30;
      break;
    default:
      break;
  }

  const cap = release.resolution ? SIZE_CAPS[release.resolution] : 8 * GB;
  if (candidate.size > cap) value -= 400;

  return value + health(candidate.seeders);
}

function maxScore(candidate: ScoreableRelease): number {
  const { release } = candidate;
  let value = 0;

  value += release.resolution ? MAX_RESOLUTION[release.resolution] : 1000;
  value += release.source ? MAX_SOURCE[release.source] : 0;
  // Inside the same resolution/source, bigger means less compression.
  value += Math.min(candidate.size / GB, 60);

  return value + health(candidate.seeders) * 0.5;
}

function minimalScore(candidate: ScoreableRelease): number {
  const sizeGb = candidate.size > 0 ? candidate.size / GB : 1;
  // Size dominates; the resolution nudge only breaks near-ties.
  let value = -sizeGb * 10;
  if (candidate.release.resolution === '720p') value += 5;
  if (candidate.release.resolution === '480p') value += 5;
  if (candidate.release.resolution === '1080p') value += 3;

  return value + health(candidate.seeders) * 0.1;
}

/**
 * Score a candidate for a profile. Always-rejected releases score
 * `-Infinity` whatever the profile (the reject rules are not preferences).
 */
export function score(
  candidate: ScoreableRelease,
  profile: QualityProfile,
  options: QualityOptions = {},
): number {
  if (isRejected(candidate.release)) return Number.NEGATIVE_INFINITY;
  switch (profile) {
    case 'max':
      return maxScore(candidate);
    case 'minimal':
      return minimalScore(candidate);
    case 'manual':
    case 'auto':
    default:
      // Manual shows the list ordered by the Auto score; the user decides.
      return autoScore(candidate, options);
  }
}

/** Best candidate for the profile, or `null` when none is acceptable. */
export function pickRelease<T extends ScoreableRelease>(
  candidates: readonly T[],
  profile: QualityProfile,
  options: QualityOptions = {},
): T | null {
  let best: T | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates) {
    const value = score(candidate, profile, options);
    if (!Number.isFinite(value)) continue;
    if (best === null || value > bestScore) {
      best = candidate;
      bestScore = value;
    }
  }
  return best;
}

/** Compact human label stored on the item, e.g. `1080p WEB-DL H.264`. */
export function qualityLabel(release: ParsedRelease): string {
  const parts: (string | undefined)[] = [
    release.resolution,
    release.source,
    release.codec,
  ];
  return parts.filter((part) => part !== undefined).join(' ');
}

/**
 * "Is this release a better version of the movie I already have?" (S8)
 *
 * A download is expensive and swapping the file is destructive, so an upgrade
 * only runs when the answer is unambiguous. The comparison is lexicographic
 * over three ranks:
 *
 * 1. **resolution** — `480p < 720p < 1080p < 2160p`; a release whose name does
 *    not say (rank 0) is below all of them, and so is an item whose current
 *    release is unknown (`null`). Resolution first means a 1080p WEBRip does
 *    beat a 720p WEB-DL: more pixels are never a downgrade.
 * 2. **source** — the profile's own ordering: Auto puts WEB-DL above BluRay
 *    (smaller, same picture), Max puts BluRay above WEB-DL, and Minimal has
 *    no source preference at all (it is a size policy, so it can only upgrade
 *    the resolution).
 * 3. **codec** — Auto/Manual only: H.264 first, HEVC or AV1 next when there
 *    is a hardware transcoder, and any of them above HEVC without one. Max
 *    and Minimal have no codec preference.
 *
 * Size, seeders and the swarm play no part: they decide *which* of the better
 * candidates to take (via `pickRelease`), not whether an upgrade happens.
 */
export interface ReleaseOrder {
  resolution: number;
  source: number;
  codec: number;
}

const RESOLUTION_ORDER: Record<Resolution, number> = {
  '480p': 1,
  '720p': 2,
  '1080p': 3,
  '2160p': 4,
};

/** Auto: a clean WEB-DL over a remux; Max: the disc source wins. */
const AUTO_SOURCE_ORDER: Record<ReleaseSource, number> = {
  'WEB-DL': 5,
  BluRay: 4,
  BDRip: 3,
  WEBRip: 2,
  HDTV: 1,
  CAM: 0,
  TS: 0,
  TC: 0,
  SCR: 0,
};

const MAX_SOURCE_ORDER: Record<ReleaseSource, number> = {
  BluRay: 5,
  'WEB-DL': 4,
  BDRip: 3,
  WEBRip: 2,
  HDTV: 1,
  CAM: 0,
  TS: 0,
  TC: 0,
  SCR: 0,
};

function codecOrder(
  release: ParsedRelease,
  options: QualityOptions,
): number {
  switch (release.codec) {
    case 'H.264':
      return 3;
    case 'H.265':
      return options.preferH264 ? 1 : 2;
    case 'AV1':
      return options.preferH264 ? 1 : 2;
    default:
      return 0;
  }
}

/** The comparable ranks of one release under one profile (S8). */
export function releaseOrder(
  release: ParsedRelease,
  profile: QualityProfile,
  options: QualityOptions = {},
): ReleaseOrder {
  const resolution = release.resolution
    ? RESOLUTION_ORDER[release.resolution]
    : 0;
  if (profile === 'max') {
    return {
      resolution,
      source: release.source ? MAX_SOURCE_ORDER[release.source] : 0,
      codec: 0,
    };
  }
  if (profile === 'minimal') {
    // Size dominates every other axis in this profile: no source/codec order.
    return { resolution, source: 0, codec: 0 };
  }
  return {
    resolution,
    source: release.source ? AUTO_SOURCE_ORDER[release.source] : 0,
    codec: codecOrder(release, options),
  };
}

/**
 * Strictly better per `releaseOrder`. `null` = the current release is unknown,
 * which ranks below any release whose name says its resolution.
 */
export function isBetterRelease(
  candidate: ParsedRelease,
  current: ParsedRelease | null,
  profile: QualityProfile,
  options: QualityOptions = {},
): boolean {
  const next = releaseOrder(candidate, profile, options);
  const now = current
    ? releaseOrder(current, profile, options)
    : { resolution: 0, source: 0, codec: 0 };
  if (next.resolution !== now.resolution) {
    return next.resolution > now.resolution;
  }
  if (next.source !== now.source) return next.source > now.source;
  return next.codec > now.codec;
}

/** Type guard for a profile name coming from config or a request body. */
export function isQualityProfile(value: unknown): value is QualityProfile {
  return (
    typeof value === 'string' &&
    (QUALITY_PROFILES as readonly string[]).includes(value)
  );
}
