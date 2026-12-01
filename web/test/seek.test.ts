import { describe, it, expect } from 'vitest';
import {
  barFractions,
  bufferedFraction,
  fractionAtTime,
  skipTime,
  timeAtPointer,
  type TrackGeometry,
} from '../src/lib/seek';

const track: TrackGeometry = {
  clientX: 600,
  trackLeft: 100,
  trackWidth: 1_000,
  duration: 2_000,
};

describe('timeAtPointer', () => {
  it('maps the pointer to a position on the bar', () => {
    expect(timeAtPointer(track)).toBe(1_000);
    expect(timeAtPointer({ ...track, clientX: 100 })).toBe(0);
    expect(timeAtPointer({ ...track, clientX: 350 })).toBe(500);
  });

  it('clamps a pointer that leaves the bar mid-drag', () => {
    expect(timeAtPointer({ ...track, clientX: 40 })).toBe(0);
    expect(timeAtPointer({ ...track, clientX: -900 })).toBe(0);
    expect(timeAtPointer({ ...track, clientX: 1_100 })).toBe(2_000);
    expect(timeAtPointer({ ...track, clientX: 9_999 })).toBe(2_000);
  });

  it('seeks nowhere while the duration is unknown or the bar has no width', () => {
    const noDuration = Number.POSITIVE_INFINITY;
    expect(timeAtPointer({ ...track, duration: noDuration })).toBe(0);
    expect(timeAtPointer({ ...track, duration: Number.NaN })).toBe(0);
    expect(timeAtPointer({ ...track, duration: 0 })).toBe(0);
    expect(timeAtPointer({ ...track, trackWidth: 0 })).toBe(0);
  });
});

describe('fractionAtTime', () => {
  it('reports the played share of the bar', () => {
    expect(fractionAtTime(500, 2_000)).toBe(0.25);
    expect(fractionAtTime(0, 2_000)).toBe(0);
    expect(fractionAtTime(2_000, 2_000)).toBe(1);
  });

  it('clamps and survives an unknown duration', () => {
    expect(fractionAtTime(3_000, 2_000)).toBe(1);
    expect(fractionAtTime(-10, 2_000)).toBe(0);
    expect(fractionAtTime(10, Number.POSITIVE_INFINITY)).toBe(0);
    expect(fractionAtTime(10, Number.NaN)).toBe(0);
  });
});

describe('bufferedFraction', () => {
  it('reports how far the range holding the playhead reaches', () => {
    expect(
      bufferedFraction([{ start: 0, end: 1_500 }], 300, 2_000),
    ).toBeCloseTo(0.75);
  });

  it('ignores ranges the playhead is not in', () => {
    expect(
      bufferedFraction(
        [
          { start: 0, end: 400 },
          { start: 900, end: 1_800 },
        ],
        500,
        2_000,
      ),
    ).toBe(0);
  });

  it('returns 0 when nothing is buffered or the duration is unknown', () => {
    expect(bufferedFraction([], 500, 2_000)).toBe(0);
    expect(bufferedFraction([{ start: 0, end: 1_000 }], 0, Number.NaN)).toBe(0);
  });

  it('uses the range holding the playhead, not a later one', () => {
    expect(
      bufferedFraction(
        [
          { start: 0, end: 1_000 },
          { start: 1_200, end: 1_800 },
        ],
        1_300,
        2_000,
      ),
    ).toBeCloseTo(0.9);
  });
});

describe('barFractions', () => {
  it('draws the buffered range ahead of the played portion', () => {
    expect(barFractions(500, [{ start: 0, end: 1_500 }], 2_000)).toEqual({
      played: 0.25,
      buffered: 0.75,
    });
  });

  it('never draws the buffer behind the playhead', () => {
    // The last buffered range can end a frame behind the playhead.
    expect(barFractions(1_600, [{ start: 0, end: 1_500 }], 2_000)).toEqual({
      played: 0.8,
      buffered: 0.8,
    });
  });

  it('stays at zero while the duration is unknown', () => {
    expect(
      barFractions(10, [{ start: 0, end: 1_000 }], Number.POSITIVE_INFINITY),
    ).toEqual({ played: 0, buffered: 0 });
  });
});

describe('skipTime', () => {
  it('steps back 10 s and forward 30 s', () => {
    expect(skipTime(100, -10, 2_000)).toBe(90);
    expect(skipTime(100, 30, 2_000)).toBe(130);
  });

  it('clamps to the stream bounds', () => {
    expect(skipTime(4, -10, 2_000)).toBe(0);
    expect(skipTime(1_980, 30, 2_000)).toBe(2_000);
  });

  it('still clamps a back step when the duration is unknown', () => {
    expect(skipTime(4, -10, Number.POSITIVE_INFINITY)).toBe(0);
    expect(skipTime(4, -10, Number.NaN)).toBe(0);
    expect(skipTime(100, 30, Number.POSITIVE_INFINITY)).toBe(130);
  });
});
