import { describe, it, expect } from 'vitest';
import {
  SHIFT_LOOKUP_TOLERANCE_SECONDS,
  createTimelineMap,
  shiftFromInitPts,
} from '../src/lib/timeline-map';

describe('shiftFromInitPts', () => {
  it('divides the init PTS by its timescale', () => {
    // The L32 case: hls.js re-based the timeline by 6.903 s after a seek.
    expect(shiftFromInitPts(621_270, 90_000)).toBeCloseTo(6.903, 6);
    expect(shiftFromInitPts(0, 90_000)).toBe(0);
    expect(shiftFromInitPts(90_000, 90_000)).toBe(1);
  });

  it('refuses a timescale it cannot divide by', () => {
    expect(shiftFromInitPts(9_000, 0)).toBe(0);
    expect(shiftFromInitPts(9_000, -90_000)).toBe(0);
    expect(shiftFromInitPts(9_000, Number.NaN)).toBe(0);
  });

  it('refuses an init PTS that is not a finite number', () => {
    expect(shiftFromInitPts(Number.NaN, 90_000)).toBe(0);
    expect(shiftFromInitPts(Number.POSITIVE_INFINITY, 90_000)).toBe(0);
  });

  it('keeps a negative base time (a stream that starts before zero)', () => {
    expect(shiftFromInitPts(-9_000, 90_000)).toBeCloseTo(-0.1, 10);
  });
});

describe('createTimelineMap', () => {
  it('has no shift before anything was buffered', () => {
    const map = createTimelineMap();

    expect(map.shiftAt(0)).toBe(0);
    expect(map.shiftAt(600)).toBe(0);
    expect(map.ranges()).toEqual([]);
  });

  it('returns the shift of the single range it knows', () => {
    const map = createTimelineMap();
    map.record({ start: 0, end: 116.9, shift: 0 });

    expect(map.shiftAt(0)).toBe(0);
    expect(map.shiftAt(50)).toBe(0);
    expect(map.shiftAt(116.9)).toBe(0);
    expect(map.ranges()).toEqual([{ start: 0, end: 116.9, shift: 0 }]);
  });

  it('maps the two timelines the L32 seek produced', () => {
    // Continuous play from 0 (no re-base) plus the re-based stretch after a
    // seek to 600: for the second one file time = media time + 6.903.
    const map = createTimelineMap();
    map.record({ start: 0, end: 116.9, shift: 0 });
    map.record({ start: 596.9, end: 719.5, shift: 6.903 });

    expect(map.shiftAt(50)).toBe(0);
    expect(map.shiftAt(116.9)).toBe(0);
    expect(map.shiftAt(596.9)).toBeCloseTo(6.903, 6);
    expect(map.shiftAt(600)).toBeCloseTo(6.903, 6);
    expect(map.shiftAt(606.9)).toBeCloseTo(6.903, 6);
    expect(map.ranges()).toHaveLength(2);
  });

  it('lets the newest range win where they overlap', () => {
    const map = createTimelineMap();
    map.record({ start: 0, end: 200, shift: 0 });
    map.record({ start: 50, end: 100, shift: 5 });

    expect(map.shiftAt(25)).toBe(0);
    expect(map.shiftAt(75)).toBe(5);
    expect(map.shiftAt(150)).toBe(0);
    // The overlap is gone: the old range was trimmed to its two ends.
    expect(map.ranges()).toEqual([
      { start: 0, end: 50, shift: 0 },
      { start: 50, end: 100, shift: 5 },
      { start: 100, end: 200, shift: 0 },
    ]);
  });

  it('trims a partly overlapping older range', () => {
    const map = createTimelineMap();
    map.record({ start: 0, end: 100, shift: 0 });
    map.record({ start: 50, end: 150, shift: 3 });

    expect(map.shiftAt(25)).toBe(0);
    expect(map.shiftAt(75)).toBe(3);
    expect(map.shiftAt(120)).toBe(3);
    expect(map.ranges()).toEqual([
      { start: 0, end: 50, shift: 0 },
      { start: 50, end: 150, shift: 3 },
    ]);
  });

  it('joins neighbours that carry the same shift', () => {
    const map = createTimelineMap();
    map.record({ start: 0, end: 6, shift: 2 });
    map.record({ start: 6, end: 12, shift: 2 });
    map.record({ start: 12, end: 18, shift: 2 });

    expect(map.ranges()).toEqual([{ start: 0, end: 18, shift: 2 }]);
    expect(map.shiftAt(15)).toBe(2);
  });

  it('looks up a gap only within a second of a known range', () => {
    const map = createTimelineMap();
    map.record({ start: 0, end: 100, shift: 5 });
    map.record({ start: 200, end: 300, shift: 9 });

    // Just past the first range: still its shift, not the newest one.
    expect(map.shiftAt(100 + SHIFT_LOOKUP_TOLERANCE_SECONDS)).toBe(5);
    expect(map.shiftAt(100.5)).toBe(5);
    // Just before the second range: that one.
    expect(map.shiftAt(199.5)).toBe(9);
    expect(map.shiftAt(200 - SHIFT_LOOKUP_TOLERANCE_SECONDS)).toBe(9);
  });

  it('falls back to the newest shift in the middle of a long gap', () => {
    const map = createTimelineMap();
    map.record({ start: 0, end: 100, shift: 5 });
    map.record({ start: 200, end: 300, shift: 9 });

    // Nothing within a second either way: the most recently recorded wins.
    expect(map.shiftAt(100.5 + SHIFT_LOOKUP_TOLERANCE_SECONDS)).toBe(9);
    expect(map.shiftAt(150)).toBe(9);
    expect(map.shiftAt(1_000)).toBe(9);
  });

  it('keeps the newest shift even when the newest range says something else', () => {
    const map = createTimelineMap();
    map.record({ start: 0, end: 10, shift: 4 });
    map.record({ start: 500, end: 600, shift: -2 });

    expect(map.shiftAt(300)).toBe(-2);
  });

  it('handles negative ranges, which a stream can report', () => {
    const map = createTimelineMap();
    map.record({ start: -10, end: -1, shift: 2 });

    expect(map.shiftAt(-5)).toBe(2);
    expect(map.shiftAt(-0.5)).toBe(2);
  });

  it('ignores a record it cannot use', () => {
    const map = createTimelineMap();
    map.record({ start: 0, end: 10, shift: 1 });
    map.record({ start: 20, end: 20, shift: 5 });
    map.record({ start: Number.NaN, end: 40, shift: 7 });
    map.record({ start: 30, end: 40, shift: Number.NaN });

    expect(map.ranges()).toEqual([{ start: 0, end: 10, shift: 1 }]);
    // An ignored record is not “the most recently recorded shift” either.
    expect(map.shiftAt(1_000)).toBe(1);
  });

  it('orders a record given backwards', () => {
    const map = createTimelineMap();
    map.record({ start: 30, end: 20, shift: 1 });

    expect(map.ranges()).toEqual([{ start: 20, end: 30, shift: 1 }]);
    expect(map.shiftAt(25)).toBe(1);
  });

  it('answers zero for a time it cannot read', () => {
    const map = createTimelineMap();
    map.record({ start: 0, end: 10, shift: 4 });

    expect(map.shiftAt(Number.NaN)).toBe(0);
    expect(map.shiftAt(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('forgets everything on clear, including the newest shift', () => {
    const map = createTimelineMap();
    map.record({ start: 596.9, end: 719.5, shift: 6.903 });

    map.clear();

    expect(map.ranges()).toEqual([]);
    expect(map.shiftAt(600)).toBe(0);
    expect(map.shiftAt(1_000)).toBe(0);
  });
});
