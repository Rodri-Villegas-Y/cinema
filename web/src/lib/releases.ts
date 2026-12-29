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
  /** The indexer that found it (`YTS`, `The Pirate Bay`…), `null` when none. */
  indexer: string | null;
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
  /** T2: the release the item's file on disk came from. */
  current: boolean;
  /** `Previous release · 98%`, `null` for any other. */
  previous: string | null;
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
  if (release.current) return 'This is the file you have now';
  if (release.rejectedReason) {
    return `Not eligible for your profile — ${release.rejectedReason}`;
  }
  if (!release.eligible) return 'Not eligible for your profile';
  if (release.id === null) return 'No info hash: this release cannot be chosen';
  return null;
}

/** One release as the dialog shows it. */
export function releaseRow(release: ReleaseOption): ReleaseRow {
  // A previous release no indexer lists any more has no size or swarm.
  const unlisted = Boolean(release.previous) && release.sizeBytes === 0;
  const percent = Math.round((release.fraction ?? 0) * 100);
  return {
    id: release.id,
    name: release.name,
    // Older payloads (before T1) simply have no indexer name.
    indexer: release.indexer ?? null,
    quality: releaseQualityLabel(release),
    size: unlisted ? '' : formatSize(release.sizeBytes),
    seeders: unlisted ? '' : releaseSeedersLabel(release.seeders),
    previous: release.previous ? `Previous release · ${percent}%` : null,
    languages: [...release.languages],
    recommended: release.recommended,
    // Older payloads (before T2) simply have no flag.
    current: Boolean(release.current),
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

/** T2: the release the item's file on disk came from, or `null`. */
export function currentRelease(
  releases: readonly ReleaseOption[],
): ReleaseOption | null {
  return releases.find((release) => release.current) ?? null;
}

/** `720p` → 720; anything that is not a resolution → `null`. */
export function resolutionRank(resolution: string | null): number | null {
  const match = /^(\d{3,4})p$/.exec((resolution ?? '').trim());
  return match ? Number(match[1]) : null;
}

/**
 * T2: the muted line under a replacement that is not sharper than the file on
 * disk. It is a note, never a block: choosing the 720p that carries the
 * original audio is the whole point of the screen.
 */
export function replacementNote(
  release: ReleaseOption,
  current: ReleaseOption | null,
): string | null {
  if (!current) return null;
  const next = resolutionRank(release.resolution);
  const now = resolutionRank(current.resolution);
  if (next === null || now === null || next >= now) return null;
  return 'Lower resolution than your current file';
}

/**
 * The rows of the replace mode: the same list, plus the "Current" mark and
 * the lower-resolution warning. The current row stays visible (the user has
 * to see which release the file came from) but `isSelectable` refuses it.
 */
export function replacementRows(
  releases: readonly ReleaseOption[],
): ReleaseRow[] {
  const current = currentRelease(releases);
  return releases.map((release) => {
    const row = releaseRow(release);
    const notes = [replacementNote(release, current), row.note].filter(
      (note): note is string => note !== null,
    );
    return { ...row, note: notes.length > 0 ? notes.join(' · ') : null };
  });
}

/** S3: the rows while a release downloads; that one is marked as current. */
export function switchRows(releases: readonly ReleaseOption[]): ReleaseRow[] {
  return releases.map((release) => {
    const row = releaseRow(release);
    return row.current
      ? { ...row, note: 'This is the release downloading now' }
      : row;
  });
}

/** A release with no info hash (or the current one) cannot be chosen. */
export function isSelectable(row: ReleaseRow): boolean {
  return row.id !== null && !row.current;
}
