/**
 * Edge-scroll planning for the TV remote.
 *
 * Validated behaviour of the reference TV (Samsung Tizen 9.0, Chrome 120,
 * remote TM2350E): the remote drives a *mouse pointer* and emits no key
 * events. When the pointer reaches a screen edge, the browser starts firing
 * `wheel` events — `deltaX` or `deltaY` depending on the direction. Rows must
 * therefore scroll from wheel events while the pointer sits on the left or
 * right edge, and must leave the page alone otherwise (a mid-screen or
 * top/bottom wheel keeps scrolling the page vertically, which is how the
 * Browse grid is read).
 *
 * This module is pure so the rules can be tested without a browser.
 */

/** Fraction of the viewport width on each side that counts as "an edge". */
export const EDGE_ZONE_RATIO = 0.18;
/** How much of the visible row width one wheel step advances. */
export const STEP_RATIO = 0.7;
/** Never advance by less than one card. */
export const MIN_STEP = 160;
/** Keep a single step from skipping an entire long row. */
export const MAX_STEP = 1200;

export interface RowGeometry {
  /** Viewport width in CSS px. */
  viewportWidth: number;
  /** Visible (client) width of the row in CSS px. */
  rowWidth: number;
  /** Row top in viewport coordinates. */
  rowTop: number;
  /** Row bottom in viewport coordinates. */
  rowBottom: number;
}

export interface WheelSample {
  clientX: number;
  clientY: number;
  deltaX: number;
  deltaY: number;
}

export interface EdgeScrollPlan {
  /** Whether the row should consume (and `preventDefault`) the wheel event. */
  applies: boolean;
  /** -1 = previous items, 1 = next items, 0 = nothing to scroll. */
  direction: -1 | 0 | 1;
  /** Advance distance in CSS px (0 when the row is not visible). */
  step: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Advance distance for one step of a row this wide (also used by buttons). */
export function stepFor(rowWidth: number): number {
  return clamp(Math.round(rowWidth * STEP_RATIO), MIN_STEP, MAX_STEP);
}

export function planEdgeScroll(
  row: RowGeometry,
  wheel: WheelSample,
): EdgeScrollPlan {
  const step = stepFor(row.rowWidth);
  const ignored: EdgeScrollPlan = { applies: false, direction: 0, step };

  // Wheel events with no movement carry no intent.
  if (wheel.deltaX === 0 && wheel.deltaY === 0) return ignored;
  // Nothing to scroll, or the pointer is not over this row.
  if (!(row.rowWidth > 0)) return ignored;
  if (wheel.clientY < row.rowTop || wheel.clientY > row.rowBottom) {
    return ignored;
  }

  // The pointer's edge decides the direction; the wheel sign does not (the
  // TV may report either delta axis for the same gesture).
  const edgeZone = row.viewportWidth * EDGE_ZONE_RATIO;
  if (wheel.clientX <= edgeZone) return { applies: true, direction: -1, step };
  if (wheel.clientX >= row.viewportWidth - edgeZone) {
    return { applies: true, direction: 1, step };
  }

  return ignored;
}
