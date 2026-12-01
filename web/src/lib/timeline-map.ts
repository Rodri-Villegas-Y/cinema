/**
 * Media time ↔ file time for the player (L32).
 *
 * hls.js puts every appended fragment on the media timeline itself: it sets
 * `SourceBuffer.timestampOffset = -initPTS / timescale`, so after a seek the
 * browser's `currentTime` is the file's time *minus* whatever re-base hls.js
 * applied. Jellyfin's stream-copy playlist claims 6.000 s segments that are
 * really longer, so a seek makes hls.js re-base the timeline by ~6.9 s while
 * the fragments buffered earlier keep the old (usually zero) shift.
 *
 * Subtitles are written in file time, so the player must add the shift of the
 * fragment that covers `currentTime`. This module remembers `{ start, end,
 * shift }` per buffered media range (shift = seconds to ADD to media time to
 * get file time) and answers the shift for any point.
 *
 * Pure: no DOM, no hls.js import, table-tested in `test/timeline-map.test.ts`.
 */

/** One stretch of the media timeline, in media seconds. */
export interface ShiftRange {
  start: number;
  end: number;
  shift: number;
}

/** How far outside a recorded range a lookup still trusts its shift. */
export const SHIFT_LOOKUP_TOLERANCE_SECONDS = 1;

/**
 * The shift hls.js applied for a fragment: its `INIT_PTS_FOUND` payload divides
 * straight into seconds (`timestampOffset` is the same number negated). An
 * unusable timescale means "no shift", never `NaN`.
 */
export function shiftFromInitPts(initPTS: number, timescale: number): number {
  if (!Number.isFinite(initPTS) || !Number.isFinite(timescale)) return 0;
  if (!(timescale > 0)) return 0;
  return initPTS / timescale;
}

export interface TimelineMap {
  /** Remember that `range` maps with its shift; it wins over older ranges. */
  record(range: ShiftRange): void;
  /** The shift to add to `mediaTime` to get file time. */
  shiftAt(mediaTime: number): number;
  clear(): void;
  /** The ranges as they stand, sorted and merged (for tests and debugging). */
  ranges(): readonly ShiftRange[];
}

/** A record we can actually use, or `null` for anything unusable. */
function usable(
  range: ShiftRange,
): { start: number; end: number; shift: number } | null {
  if (
    !Number.isFinite(range.start) ||
    !Number.isFinite(range.end) ||
    !Number.isFinite(range.shift)
  ) {
    return null;
  }
  const start = Math.min(range.start, range.end);
  const end = Math.max(range.start, range.end);
  // A zero-length range covers nothing; keeping it would only add noise.
  if (!(end > start)) return null;
  return { start, end, shift: range.shift };
}

/** Join neighbours that continue with the same shift, so lookups stay cheap. */
function coalesce(ranges: readonly ShiftRange[]): ShiftRange[] {
  const merged: ShiftRange[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && last.shift === range.shift && last.end === range.start) {
      merged[merged.length - 1] = {
        start: last.start,
        end: range.end,
        shift: last.shift,
      };
      continue;
    }
    merged.push(range);
  }
  return merged;
}

export function createTimelineMap(): TimelineMap {
  let list: ShiftRange[] = [];
  /** The shift of the last usable record: the guess for unexplored time. */
  let newest = 0;

  const record = (range: ShiftRange): void => {
    const next = usable(range);
    if (!next) return;

    const kept: ShiftRange[] = [];
    for (const existing of list) {
      if (existing.end <= next.start || existing.start >= next.end) {
        kept.push(existing);
        continue;
      }
      // Overlapping means "hls.js re-based here": the newer record wins, so
      // the older range only keeps the parts the new one does not cover.
      if (existing.start < next.start) {
        kept.push({
          start: existing.start,
          end: next.start,
          shift: existing.shift,
        });
      }
      if (existing.end > next.end) {
        kept.push({
          start: next.end,
          end: existing.end,
          shift: existing.shift,
        });
      }
    }
    kept.push(next);
    kept.sort((a, b) => a.start - b.start);
    list = coalesce(kept);
    newest = next.shift;
  };

  const shiftAt = (mediaTime: number): number => {
    if (list.length === 0) return 0;
    // `currentTime` can be NaN before metadata; the vertex happens too.
    if (!Number.isFinite(mediaTime)) return 0;

    let nearest: ShiftRange | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const range of list) {
      if (mediaTime >= range.start && mediaTime <= range.end) {
        return range.shift;
      }
      const distance =
        mediaTime < range.start
          ? range.start - mediaTime
          : mediaTime - range.end;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = range;
      }
    }
    if (nearest && nearestDistance <= SHIFT_LOOKUP_TOLERANCE_SECONDS) {
      return nearest.shift;
    }
    return newest;
  };

  return {
    record,
    shiftAt,
    clear: () => {
      list = [];
      newest = 0;
    },
    ranges: () => list.map((range) => ({ ...range })),
  };
}
