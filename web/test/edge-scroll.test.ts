import { describe, it, expect } from 'vitest';
import {
  EDGE_ZONE_RATIO,
  MAX_STEP,
  MIN_STEP,
  planEdgeScroll,
  type RowGeometry,
  type WheelSample,
} from '../src/lib/edge-scroll';

const VIEWPORT = 1536;

const row: RowGeometry = {
  viewportWidth: VIEWPORT,
  rowWidth: 1400,
  rowTop: 200,
  rowBottom: 620,
};

function wheel(overrides: Partial<WheelSample> = {}): WheelSample {
  return { clientX: 760, clientY: 400, deltaX: 0, deltaY: 100, ...overrides };
}

describe('planEdgeScroll', () => {
  it('scrolls back when the pointer sits on the left edge', () => {
    const plan = planEdgeScroll(row, wheel({ clientX: 10 }));
    expect(plan).toMatchObject({ applies: true, direction: -1 });
  });

  it('scrolls forward when the pointer sits on the right edge', () => {
    const plan = planEdgeScroll(row, wheel({ clientX: VIEWPORT - 10 }));
    expect(plan).toMatchObject({ applies: true, direction: 1 });
  });

  it('treats the exact edge-zone boundary as an edge', () => {
    const boundary = VIEWPORT * EDGE_ZONE_RATIO;
    expect(planEdgeScroll(row, wheel({ clientX: boundary })).direction).toBe(
      -1,
    );
    expect(
      planEdgeScroll(row, wheel({ clientX: VIEWPORT - boundary })).direction,
    ).toBe(1);
  });

  it('leaves the page to scroll when the pointer is mid-screen', () => {
    expect(planEdgeScroll(row, wheel({ clientX: VIEWPORT / 2 }))).toEqual({
      applies: false,
      direction: 0,
      step: planEdgeScroll(row, wheel()).step,
    });
  });

  it('ignores wheel events whose pointer is outside the row band', () => {
    expect(
      planEdgeScroll(row, wheel({ clientX: 10, clientY: 100 })).applies,
    ).toBe(false);
    expect(
      planEdgeScroll(row, wheel({ clientX: 10, clientY: 700 })).applies,
    ).toBe(false);
  });

  it('ignores empty wheel events', () => {
    const plan = planEdgeScroll(
      row,
      wheel({ clientX: 10, deltaX: 0, deltaY: 0 }),
    );
    expect(plan.applies).toBe(false);
    expect(plan.direction).toBe(0);
  });

  it('accepts both deltaX and deltaY as the wheel signal', () => {
    const horizontal = planEdgeScroll(
      row,
      wheel({ clientX: VIEWPORT - 10, deltaX: 40, deltaY: 0 }),
    );
    const vertical = planEdgeScroll(
      row,
      wheel({ clientX: VIEWPORT - 10, deltaX: 0, deltaY: 40 }),
    );
    expect(horizontal).toMatchObject({ applies: true, direction: 1 });
    expect(vertical).toMatchObject({ applies: true, direction: 1 });
  });

  it('uses the pointer edge, not the wheel direction, to pick a side', () => {
    const plan = planEdgeScroll(
      row,
      wheel({ clientX: 10, deltaX: -120, deltaY: 240 }),
    );
    expect(plan.direction).toBe(-1);
  });

  it('steps by a fraction of the visible row width, clamped', () => {
    const wide = planEdgeScroll(
      { ...row, rowWidth: 1500 },
      wheel({ clientX: 10 }),
    );
    expect(wide.step).toBe(1050);
    const narrow = planEdgeScroll(
      { ...row, rowWidth: 100 },
      wheel({ clientX: 10 }),
    );
    expect(narrow.step).toBe(MIN_STEP);
    const huge = planEdgeScroll(
      { ...row, rowWidth: 5000 },
      wheel({ clientX: 10 }),
    );
    expect(huge.step).toBe(MAX_STEP);
  });

  it('ignores rows with nothing visible', () => {
    const plan = planEdgeScroll(
      { ...row, rowWidth: 0 },
      wheel({ clientX: 10 }),
    );
    expect(plan.applies).toBe(false);
  });
});
