/**
 * VHS shelf helpers (movie-lists, L7/L8).
 *
 * The Library screen shows the user's lists as VHS cassettes on a wooden
 * shelf. Everything here is pure so it can be tested in node: the stable
 * label colors, the carousel math for more than six lists, the reveal of the
 * selected cassette, the mouse-only hover preview and the drag payload.
 */

import type { LibraryItem } from './api';

/** Six cassettes fit on the shelf at 1240px; more of them scroll as a carousel. */
export const VHS_SHELF_SIZE = 6;

/** The VHS interference flash when the open list changes (L7/L9). */
export const VHS_INTERFERENCE_MS = 300;

/** The private MIME of a dragged library movie (never sent to the backend). */
export const VHS_DRAG_MIME = 'application/x-cinema-movie';

/** The backend trims and caps list names at 100 characters (T2). */
export const VHS_LIST_NAME_MAX = 100;

/** Label colors a cassette can wear: two stripes for the paper label. */
export const VHS_COLORS = [
  { id: 'red', label: 'Red', stripe: '#e0142f', stripeAlt: '#ff6b7d' },
  { id: 'amber', label: 'Amber', stripe: '#e88b0c', stripeAlt: '#ffc766' },
  { id: 'lime', label: 'Lime', stripe: '#7bc00f', stripeAlt: '#b8ec5c' },
  { id: 'teal', label: 'Teal', stripe: '#0f9c94', stripeAlt: '#5fe0d6' },
  { id: 'sky', label: 'Sky', stripe: '#1f7fd6', stripeAlt: '#6fbcff' },
  { id: 'violet', label: 'Violet', stripe: '#6d3ad6', stripeAlt: '#a98aff' },
  { id: 'magenta', label: 'Magenta', stripe: '#c11b8f', stripeAlt: '#f472d0' },
  { id: 'orange', label: 'Orange', stripe: '#d9551c', stripeAlt: '#ffa06b' },
] as const;

export type VhsColor = (typeof VHS_COLORS)[number];
export type VhsColorId = VhsColor['id'];

/** The palette slot a list falls into; a bad id lands on the first slot. */
function colorSlot(listId: number): number {
  return Number.isInteger(listId) && listId > 0
    ? (listId - 1) % VHS_COLORS.length
    : 0;
}

/**
 * The label color of a list: its server id picks a palette entry, so the
 * same list keeps the same color across reloads and devices, and
 * neighbouring lists never start out identical (L8: no swatches).
 */
export function defaultVhsColor(listId: number): VhsColorId {
  return VHS_COLORS[colorSlot(listId)].id;
}

/** The palette entry a cassette wears (both stripes). */
export function vhsColorFor(listId: number): VhsColor {
  return VHS_COLORS[colorSlot(listId)];
}

/**
 * True only when the shelf moves from one open list to a *different* one
 * (L9): opening the first list, closing a collection, coming back from a
 * movie or refreshing never counts as a list change.
 */
export function vhsListSwitch(
  currentListId: number | null,
  nextListId: number | null,
): boolean {
  return (
    currentListId !== null &&
    nextListId !== null &&
    currentListId !== nextListId
  );
}

/**
 * The next 300 ms scanline run id for the shelf (L9). `0` means idle; a new
 * positive run id is returned only on a real A→B switch, so rapid switches
 * restart the animation (a fresh id) instead of stacking or dropping it, and
 * every other transition (first open, close, return, refresh) clears it.
 */
export function vhsShelfGlitch(
  currentRun: number,
  currentListId: number | null,
  nextListId: number | null,
): number {
  if (!vhsListSwitch(currentListId, nextListId)) return 0;
  return (Number.isInteger(currentRun) && currentRun > 0 ? currentRun : 0) + 1;
}

/** True when the shelf holds more than the six cassettes that fit at 1240px. */
export function needsShelfCarousel(listCount: number): boolean {
  return listCount > VHS_SHELF_SIZE;
}

export interface ShelfArrows {
  canPrev: boolean;
  canNext: boolean;
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** Which carousel arrows make sense at a given scroll offset (1px tolerance). */
export function shelfArrows(
  left: number,
  viewport: number,
  total: number,
): ShelfArrows {
  const safeLeft = finiteOrZero(left);
  const safeViewport = finiteOrZero(viewport);
  const safeTotal = finiteOrZero(total);
  return {
    canPrev: safeLeft > 1,
    canNext: safeLeft + safeViewport < safeTotal - 1,
  };
}

/** The scroll offset one arrow press targets: one window, clamped to the ends. */
export function shelfScrollTarget(
  left: number,
  viewport: number,
  total: number,
  direction: -1 | 1,
): number {
  const safeLeft = finiteOrZero(left);
  const safeViewport = finiteOrZero(viewport);
  const safeTotal = finiteOrZero(total);
  const maxScroll = Math.max(0, safeTotal - safeViewport);
  const target = safeLeft + direction * safeViewport;
  return Math.min(maxScroll, Math.max(0, target));
}

/**
 * The horizontal scroll offset that shows the selected cassette (L8: coming
 * back from a movie must show it even when it sits past the first page).
 * Only the shelf's own `scrollLeft` changes — the document never scrolls.
 */
export function shelfRevealTarget(
  itemLeft: number,
  itemWidth: number,
  scrollLeft: number,
  viewport: number,
  total: number,
): number {
  const left = finiteOrZero(itemLeft);
  const width = finiteOrZero(itemWidth);
  const current = finiteOrZero(scrollLeft);
  const view = finiteOrZero(viewport);
  const sum = finiteOrZero(total);
  const maxScroll = Math.max(0, sum - view);
  const clamp = (value: number) => Math.min(maxScroll, Math.max(0, value));
  // Wider than the window: its left edge is the best that fits.
  if (width >= view) return clamp(left);
  if (left < current) return clamp(left);
  if (left + width > current + view) return clamp(left + width - view);
  return current;
}

/**
 * Mouse hover preview state of one cassette (L8). The preview is a desktop
 * mouse affordance only: touch/pen never get a sticky hover, and a cassette
 * deselected under the pointer stays still until the pointer leaves.
 */
export interface VhsHoverState {
  /** The mouse is over this cassette and may lift/spin it. */
  preview: boolean;
  /** A deselect under the pointer pauses the preview until it leaves. */
  suppressed: boolean;
}

export const VHS_HOVER_IDLE: VhsHoverState = {
  preview: false,
  suppressed: false,
};

/** Entering the cassette previews it only for a real mouse. */
export function vhsPointerEnter(
  state: VhsHoverState,
  pointerType: string,
): VhsHoverState {
  if (pointerType !== 'mouse') return state;
  if (state.suppressed) return state;
  return { preview: true, suppressed: false };
}

/** Leaving the cassette clears both the preview and the deselection pause. */
export function vhsPointerLeave(): VhsHoverState {
  return VHS_HOVER_IDLE;
}

/**
 * A click always ends the hover preview: the open cassette is driven by
 * `active` (neon outline + ongoing lift/reel spin, including on return from
 * a movie), and a deselected cassette waits for the pointer to leave before
 * it may preview again.
 */
export function vhsToggleHover(wasActive: boolean): VhsHoverState {
  return wasActive
    ? { preview: false, suppressed: true }
    : { preview: false, suppressed: false };
}

/** How many movies a cassette's label counts for its list. */
export function listMovieCount(
  items: readonly LibraryItem[],
  listId: number,
): number {
  return items.filter((item) => item.listIds.includes(listId)).length;
}

/** What travels on the drag: which library row is looking for a list. */
export interface VhsDragPayload {
  itemId: number;
  tmdbId: number;
}

export function encodeVhsDrag(payload: VhsDragPayload): string {
  return JSON.stringify({ itemId: payload.itemId, tmdbId: payload.tmdbId });
}

/** The dragged movie, or `null` for anything that is not a movie payload. */
export function decodeVhsDrag(
  raw: string | null | undefined,
): VhsDragPayload | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const { itemId, tmdbId } = parsed as Record<string, unknown>;
  if (
    typeof itemId !== 'number' ||
    typeof tmdbId !== 'number' ||
    !Number.isInteger(itemId) ||
    !Number.isInteger(tmdbId) ||
    itemId <= 0 ||
    tmdbId <= 0
  ) {
    return null;
  }
  return { itemId, tmdbId };
}

/** Dropping a movie on a cassette only calls the API when it adds something. */
export function vhsDropAdds(item: LibraryItem, listId: number): boolean {
  return !item.listIds.includes(listId);
}

export type VhsListNameCheck =
  | { ok: true; name: string }
  | { ok: false; message: string };

/** Validate the "New list" name: trimmed, 1..100 characters (T2's contract). */
export function checkVhsListName(raw: string): VhsListNameCheck {
  const name = raw.trim();
  if (name.length === 0) {
    return { ok: false, message: 'Write a name for the list.' };
  }
  if (name.length > VHS_LIST_NAME_MAX) {
    return { ok: false, message: 'Use 100 characters or fewer.' };
  }
  return { ok: true, name };
}
