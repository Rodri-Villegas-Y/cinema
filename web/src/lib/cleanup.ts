/**
 * Selection and texts of the leftover-downloads cleanup dialog (S7),
 * independent of React so they are testable.
 */

import { ApiError, type CleanResult, type OrphanReport } from './api';
import { formatSize } from './library';

function entries(count: number): string {
  return count === 1 ? '1 entry' : `${count} entries`;
}

/**
 * Everything starts selected except what a torrent is still active on: it may
 * be the user's only copy. Nothing does while some kept partial data could not
 * be located, because it may be any of the listed entries.
 */
export function defaultCleanupSelection(report: OrphanReport): Set<string> {
  if (report.unresolvedPartials.length > 0) return new Set();
  return new Set(
    report.orphans.filter((entry) => !entry.active).map((entry) => entry.name),
  );
}

export function toggleSelected(
  selected: ReadonlySet<string>,
  name: string,
): Set<string> {
  const next = new Set(selected);
  if (!next.delete(name)) next.add(name);
  return next;
}

/** The selected names that are listed, in list order: what gets posted. */
export function selectedNames(
  report: OrphanReport,
  selected: ReadonlySet<string>,
): string[] {
  return report.orphans
    .map((entry) => entry.name)
    .filter((name) => selected.has(name));
}

/**
 * Size of the selection. What deleting frees (hard links do not) is only
 * known for the whole list.
 */
export function cleanSummary(
  report: OrphanReport,
  selected: ReadonlySet<string>,
): string {
  const chosen = report.orphans.filter((entry) => selected.has(entry.name));
  const total = chosen.reduce((sum, entry) => sum + entry.bytes, 0);
  const summary =
    `${chosen.length} of ${report.orphans.length} selected · ` +
    formatSize(total);
  return chosen.length === report.orphans.length
    ? `${summary} · frees ${formatSize(report.reclaimableBytes)}`
    : summary;
}

export function cleanActionLabel(count: number): string {
  return `Delete ${entries(count)}`;
}

export function unresolvedWarning(titles: string[]): string | null {
  if (titles.length === 0) return null;
  const list = titles.map((title) => `“${title}”`).join(', ');
  return (
    `The partial download of ${list} could not be located. ` +
    'Check the list: deleting its folder means starting over.'
  );
}

export function cleanResultMessage(result: CleanResult): string {
  const done =
    `Deleted ${entries(result.deleted.length)}, ` +
    `freed ${formatSize(result.freedBytes)}.`;
  return result.failed.length === 0
    ? done
    : `${done} Not deleted: ${result.failed.join(', ')}.`;
}

/** A message of its own for S3; `null` leaves it to the common one. */
export function cleanErrorMessage(
  error: unknown,
  during: 'load' | 'clean',
): string | null {
  if (!(error instanceof ApiError && error.code === 'unavailable')) return null;
  const cause = 'qBittorrent or the library could not be read';
  return during === 'clean'
    ? `${cause}, so nothing was deleted.`
    : `${cause}. Try again later.`;
}
