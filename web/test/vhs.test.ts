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
  vhsColorFor,
  vhsDropAdds,
  vhsPointerEnter,
  vhsPointerLeave,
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
