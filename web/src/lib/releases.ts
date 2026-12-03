/**
 * The advanced-download picker's rules (S1), independent of React so they are
 * testable: how one release reads (quality, size, swarm, language pills) and
 * what stops it from being chosen.
 *
 * The backend already sends the list best-first with `recommended` and
 * `eligible` decided (the same `pickRelease` the normal Download uses), so
 * nothing here re-ranks or re-decides: this is presentation only.
 */

import type { ReleaseOption } from './api';
import { formatSize } from './library';

/** One radio row of the dialog, pre-formatted. */
export interface ReleaseRow {
  /** The id sent back as `releaseId`; `null` when it cannot be chosen. */
  id: string | null;
  /** The release name, shown small and truncated. */
  name: string;
  /** `1080p WEB-DL H.265`. */
  quality: string;
  /** `4.2 GB`. */
  size: string;
  /** `40 seeders`. */
  seeders: string;
  /** Language pills read from the name. */
  languages: string[];
  /** The release the automatic pick would download. */
  recommended: boolean;
  /** False when the profile would reject it. */
  eligible: boolean;
  /** The muted note under the row, `null` when there is none. */
  note: string | null;
}

/**
 * `1080p WEB-DL H.265` — the same shape `qualityLabel` stores on the item, so
 * the row and the item's Quality field agree. A name that says nothing about
 * quality still needs a label to click on.
 */
export function releaseQualityLabel(release: ReleaseOption): string {
  const parts = [release.resolution, release.source, release.codec].filter(
    (part): part is string => typeof part === 'string' && part.length > 0,
  );
  return parts.length > 0 ? parts.join(' ') : 'Unknown quality';
}

/** `40 seeders` / `1 seeder` / `No seeders`: the swarm, in words. */
export function releaseSeedersLabel(seeders: number): string {
  if (!Number.isFinite(seeders) || seeders < 1) return 'No seeders';
  return seeders === 1 ? '1 seeder' : `${seeders} seeders`;
}

/**
 * Why this release needs a warning line, or `null`. Two different reasons: the
 * profile would reject it (the user may still choose it) and it has no info
 * hash (there is nothing to send back, so it is not selectable at all).
 */
export function releaseNote(release: ReleaseOption): string | null {
  if (release.rejectedReason) {
    return `Not eligible for your profile — ${release.rejectedReason}`;
  }
  if (!release.eligible) return 'Not eligible for your profile';
  if (release.id === null) return 'No info hash: this release cannot be chosen';
  return null;
}

/** One release as the dialog shows it. */
export function releaseRow(release: ReleaseOption): ReleaseRow {
  return {
    id: release.id,
    name: release.name,
    quality: releaseQualityLabel(release),
    size: formatSize(release.sizeBytes),
    seeders: releaseSeedersLabel(release.seeders),
    languages: [...release.languages],
    recommended: release.recommended,
    eligible: release.eligible,
    note: releaseNote(release),
  };
}

/** Every release of the list, in the order the backend ranked them. */
export function releaseRows(releases: readonly ReleaseOption[]): ReleaseRow[] {
  return releases.map(releaseRow);
}

/** The release the automatic Download would take, or `null` when none is. */
export function recommendedRelease(
  releases: readonly ReleaseOption[],
): ReleaseOption | null {
  return releases.find((release) => release.recommended) ?? null;
}

/** A release with no info hash cannot be sent back to the backend. */
export function isSelectable(row: ReleaseRow): boolean {
  return row.id !== null;
}
