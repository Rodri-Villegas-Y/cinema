import { describe, it, expect } from 'vitest';
import type { LibraryItem } from '../src/lib/api';
import {
  VHS_COLORS,
  VHS_DRAG_MIME,
  VHS_HOVER_IDLE,
  VHS_INTERFERENCE_MS,
  VHS_LIST_NAME_MAX,
  VHS_SHELF_SIZE,
  checkVhsListName,
  decodeVhsDrag,
  defaultVhsColor,
  encodeVhsDrag,
  listMovieCount,
  needsShelfCarousel,
  shelfArrows,
  shelfRevealTarget,
  shelfScrollTarget,
  vhsColorFor,
  vhsDropAdds,
  vhsListSwitch,
  vhsPointerEnter,
  vhsPointerLeave,
  vhsShelfGlitch,
  vhsToggleHover,
} from '../src/lib/vhs';

function item(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 1,
    tmdbId: 603,
    imdbId: null,
    mediaType: 'movie',
    title: 'The Matrix',
    year: 1999,
    posterPath: null,
    mediaState: 'requested',
    subtitleState: 'pending',
    qualityProfile: 'auto',
    selectedTitle: null,
    selectedInfoHash: null,
    selectedQuality: null,
    downloadPath: null,
    filePath: null,
    mediaReadyAt: null,
    error: null,
    progress: null,
    upgrade: null,
    archivedAt: null,
    listIds: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe('vhs palette', () => {
  it('offers a shelf of six at 1240px and a 300ms glitch', () => {
    expect(VHS_SHELF_SIZE).toBe(6);
    expect(VHS_INTERFERENCE_MS).toBe(300);
    expect(VHS_DRAG_MIME).toBe('application/x-cinema-movie');
  });

  it('has stable label colors with two stripes each', () => {
    expect(VHS_COLORS.length).toBeGreaterThanOrEqual(6);
    for (const color of VHS_COLORS) {
      expect(color.stripe).not.toBe(color.stripeAlt);
    }
  });
});

describe('defaultVhsColor and vhsColorFor', () => {
  it('gives every list a stable color derived from its id', () => {
    expect(defaultVhsColor(1)).toBe(defaultVhsColor(1));
    expect(defaultVhsColor(1)).not.toBe(defaultVhsColor(2));
    // The palette cycles instead of running out of colors.
    expect(defaultVhsColor(VHS_COLORS.length + 1)).toBe(defaultVhsColor(1));
  });

  it('falls back to the first color for an impossible id', () => {
    expect(defaultVhsColor(0)).toBe(VHS_COLORS[0].id);
    expect(defaultVhsColor(-4)).toBe(VHS_COLORS[0].id);
    expect(defaultVhsColor(Number.NaN)).toBe(VHS_COLORS[0].id);
  });

  it('hands the cassette the palette entry of its list', () => {
    expect(vhsColorFor(3)).toBe(
      VHS_COLORS.find((color) => color.id === defaultVhsColor(3)),
    );
    expect(vhsColorFor(0).id).toBe(VHS_COLORS[0].id);
  });
});

describe('shelf carousel', () => {
  it('only needs a carousel beyond six lists', () => {
    for (let count = 0; count <= VHS_SHELF_SIZE; count += 1) {
      expect(needsShelfCarousel(count)).toBe(false);
    }
    expect(needsShelfCarousel(VHS_SHELF_SIZE + 1)).toBe(true);
  });

  it('reports which arrows are usable at a scroll offset', () => {
    expect(shelfArrows(0, 1000, 1500)).toEqual({
      canPrev: false,
      canNext: true,
    });
    expect(shelfArrows(500, 1000, 1500)).toEqual({
      canPrev: true,
      canNext: false,
    });
    expect(shelfArrows(0, 1000, 600)).toEqual({
      canPrev: false,
      canNext: false,
    });
    expect(shelfArrows(Number.NaN, 1000, 1500)).toEqual({
      canPrev: false,
      canNext: true,
    });
  });

  it('scrolls one window per arrow and clamps at both ends', () => {
    expect(shelfScrollTarget(0, 1000, 1500, 1)).toBe(500);
    expect(shelfScrollTarget(500, 1000, 1500, -1)).toBe(0);
    expect(shelfScrollTarget(0, 1000, 2500, 1)).toBe(1000);
    expect(shelfScrollTarget(1000, 1000, 2500, 1)).toBe(1500);
    expect(shelfScrollTarget(1500, 1000, 2500, 1)).toBe(1500);
    expect(shelfScrollTarget(0, 1000, 600, 1)).toBe(0);
  });

  it('reveals the selected cassette horizontally with the smallest scroll', () => {
    // Already inside the visible window: leave the strip untouched.
    expect(shelfRevealTarget(300, 180, 0, 1000, 2400)).toBe(0);
    // Past the right edge: scroll just enough to show it whole.
    expect(shelfRevealTarget(1900, 180, 0, 1000, 2400)).toBe(1080);
    // Before the left edge: scroll back to it.
    expect(shelfRevealTarget(100, 180, 1200, 1000, 2400)).toBe(100);
    // Never past the scrollable range.
    expect(shelfRevealTarget(2200, 200, 0, 1000, 2400)).toBe(1400);
    expect(shelfRevealTarget(0, 180, 0, 1000, 600)).toBe(0);
    // A cassette wider than the window aligns to its left edge.
    expect(shelfRevealTarget(2400, 1200, 0, 1000, 4000)).toBe(2400);
    // Negative/garbage measurements never scroll backwards.
    expect(shelfRevealTarget(-50, 180, 0, 1000, 2400)).toBe(0);
    expect(shelfRevealTarget(Number.NaN, 180, 0, 1000, 2400)).toBe(0);
  });
});

describe('vhsListSwitch and vhsShelfGlitch', () => {
  it('only treats a move between two different open lists as a switch', () => {
    expect(vhsListSwitch(1, 2)).toBe(true);
    expect(vhsListSwitch(2, 1)).toBe(true);
    // First open, close, same list and no list at all are never a switch.
    expect(vhsListSwitch(null, 1)).toBe(false);
    expect(vhsListSwitch(1, null)).toBe(false);
    expect(vhsListSwitch(null, null)).toBe(false);
    expect(vhsListSwitch(1, 1)).toBe(false);
  });

  it('opens the first list without any glitch run', () => {
    expect(vhsShelfGlitch(0, null, 1)).toBe(0);
    // Returning from a movie starts from an idle shelf too.
    expect(vhsShelfGlitch(0, null, 4)).toBe(0);
  });

  it('starts one 300 ms run when moving from list A to list B', () => {
    expect(vhsShelfGlitch(0, 1, 2)).toBe(1);
  });

  it('restarts a new run for rapid list changes', () => {
    expect(vhsShelfGlitch(1, 2, 3)).toBe(2);
    expect(vhsShelfGlitch(2, 3, 1)).toBe(3);
  });

  it('clears the run when the collection is closed', () => {
    expect(vhsShelfGlitch(1, 2, null)).toBe(0);
  });
});

describe('vhs hover preview', () => {
  it('previews only for a real mouse', () => {
    expect(vhsPointerEnter(VHS_HOVER_IDLE, 'mouse')).toEqual({
      preview: true,
      suppressed: false,
    });
    expect(vhsPointerEnter(VHS_HOVER_IDLE, 'touch')).toEqual(VHS_HOVER_IDLE);
    expect(vhsPointerEnter(VHS_HOVER_IDLE, 'pen')).toEqual(VHS_HOVER_IDLE);
  });

  it('stops and pauses the preview when a cassette is deselected under the pointer', () => {
    const afterDeselect = vhsToggleHover(true);
    expect(afterDeselect).toEqual({ preview: false, suppressed: true });
    // A re-entry without leaving the cassette stays still.
    expect(vhsPointerEnter(afterDeselect, 'mouse')).toEqual(afterDeselect);
    // Touch never previews even after a deselect.
    expect(vhsPointerEnter(afterDeselect, 'touch')).toEqual(afterDeselect);
  });

  it('resumes previewing once the pointer has left the cassette', () => {
    const paused = vhsToggleHover(true);
    expect(paused.suppressed).toBe(true);
    const left = vhsPointerLeave();
    expect(left).toEqual(VHS_HOVER_IDLE);
    expect(vhsPointerEnter(left, 'mouse')).toEqual({
      preview: true,
      suppressed: false,
    });
  });

  it('ends the preview when the cassette becomes the active one', () => {
    expect(vhsToggleHover(false)).toEqual({
      preview: false,
      suppressed: false,
    });
    expect(vhsPointerLeave()).toEqual(VHS_HOVER_IDLE);
  });
});

describe('listMovieCount', () => {
  it('counts the movies of each list', () => {
    const rows = [
      item({ id: 4, listIds: [1, 2] }),
      item({ id: 5, listIds: [2] }),
      item({ id: 6, listIds: [] }),
    ];
    expect(listMovieCount(rows, 1)).toBe(1);
    expect(listMovieCount(rows, 2)).toBe(2);
    expect(listMovieCount(rows, 3)).toBe(0);
  });
});

describe('drag and drop payload', () => {
  it('round-trips the dragged movie', () => {
    const encoded = encodeVhsDrag({ itemId: 7, tmdbId: 603 });
    expect(decodeVhsDrag(encoded)).toEqual({ itemId: 7, tmdbId: 603 });
  });

  it('rejects anything that is not a movie payload', () => {
    expect(decodeVhsDrag(null)).toBeNull();
    expect(decodeVhsDrag('')).toBeNull();
    expect(decodeVhsDrag('nope')).toBeNull();
    expect(decodeVhsDrag('{"itemId":0,"tmdbId":1}')).toBeNull();
    expect(decodeVhsDrag('{"itemId":1,"tmdbId":-3}')).toBeNull();
    expect(decodeVhsDrag('{"itemId":"1","tmdbId":2}')).toBeNull();
  });

  it('only adds when the movie is not already in that list', () => {
    expect(vhsDropAdds(item({ listIds: [] }), 1)).toBe(true);
    expect(vhsDropAdds(item({ listIds: [2] }), 1)).toBe(true);
    expect(vhsDropAdds(item({ listIds: [1, 2] }), 1)).toBe(false);
  });
});

describe('checkVhsListName', () => {
  it('accepts a trimmed name up to 100 characters', () => {
    expect(VHS_LIST_NAME_MAX).toBe(100);
    expect(checkVhsListName('  koreanas  ')).toEqual({
      ok: true,
      name: 'koreanas',
    });
    const longest = 'x'.repeat(VHS_LIST_NAME_MAX);
    expect(checkVhsListName(longest)).toEqual({ ok: true, name: longest });
  });

  it('rejects an empty or too long name with a sentence', () => {
    expect(checkVhsListName('   ')).toEqual({
      ok: false,
      message: 'Write a name for the list.',
    });
    expect(checkVhsListName('x'.repeat(VHS_LIST_NAME_MAX + 1))).toEqual({
      ok: false,
      message: 'Use 100 characters or fewer.',
    });
  });
});
