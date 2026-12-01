import { describe, it, expect } from 'vitest';
import {
  CUE_CONTROL_GAP_PX,
  CUE_INSET_RATIO,
  CUE_MAX_WIDTH_RATIO,
  CUE_MIN_INSET_PX,
  pictureRect,
  subtitleBottom,
  subtitleMaxWidth,
} from '../src/lib/picture-rect';

/** The reference TV: 1536x749 CSS px, the stage keeps a 16:9 box. */
const STAGE = { width: 1536, height: 749 };

/** Blade Runner (1982) is 1920x800 = 2.4:1, so it is letterboxed. */
const WIDE_FILM = { width: 1920, height: 800 };

function expectRect(
  actual: { left: number; top: number; width: number; height: number },
  expected: { left: number; top: number; width: number; height: number },
): void {
  expect(actual.left).toBeCloseTo(expected.left, 6);
  expect(actual.top).toBeCloseTo(expected.top, 6);
  expect(actual.width).toBeCloseTo(expected.width, 6);
  expect(actual.height).toBeCloseTo(expected.height, 6);
}

describe('pictureRect', () => {
  it('fills the stage when the film is the same shape (16:9 in 16:9)', () => {
    expectRect(
      pictureRect(
        { width: 1280, height: 720 },
        {
          width: 1920,
          height: 1080,
        },
      ),
      { left: 0, top: 0, width: 1280, height: 720 },
    );
  });

  it('letterboxes a 2.4:1 film: black bars above and below', () => {
    // 1920x800 inside a 1536x749 stage: the width binds (scale 0.8).
    expectRect(pictureRect(STAGE, WIDE_FILM), {
      left: 0,
      top: 54.5,
      width: 1536,
      height: 640,
    });
  });

  it('pillarboxes a 4:3 film: black bars left and right', () => {
    // 640x480 inside a 1536x749 stage: the height binds (scale 749/480).
    expectRect(pictureRect(STAGE, { width: 640, height: 480 }), {
      left: 268.6666667,
      top: 0,
      width: 998.6666667,
      height: 749,
    });
  });

  it('returns the whole stage while the video size is unknown', () => {
    expectRect(pictureRect(STAGE, { width: 0, height: 0 }), {
      left: 0,
      top: 0,
      ...STAGE,
    });
    expectRect(pictureRect(STAGE, { width: Number.NaN, height: Number.NaN }), {
      left: 0,
      top: 0,
      ...STAGE,
    });
    expectRect(pictureRect(STAGE, { width: 1920, height: Number.NaN }), {
      left: 0,
      top: 0,
      ...STAGE,
    });
  });

  it('collapses to nothing when the stage was not measured yet', () => {
    const empty = { left: 0, top: 0, width: 0, height: 0 };
    expectRect(pictureRect({ width: 0, height: 0 }, WIDE_FILM), empty);
    expectRect(
      pictureRect({ width: Number.NaN, height: Number.NaN }, WIDE_FILM),
      empty,
    );
    expectRect(pictureRect(STAGE, { width: -1920, height: -800 }), {
      left: 0,
      top: 0,
      ...STAGE,
    });
  });
});

describe('subtitleBottom', () => {
  const letterboxed = pictureRect(STAGE, WIDE_FILM);
  const barUnder = STAGE.height - letterboxed.top - letterboxed.height;

  it('sits inside the picture, just above its bottom edge', () => {
    // 6 % of the 640 px picture height is more than the 24 px floor.
    const inset = letterboxed.height * CUE_INSET_RATIO;
    expect(inset).toBeGreaterThan(CUE_MIN_INSET_PX);
    expect(
      subtitleBottom(STAGE, letterboxed, {
        controlsVisible: false,
        controlsHeight: 0,
      }),
    ).toBeCloseTo(barUnder + inset, 6);
  });

  it('clears the black bar under a letterboxed film', () => {
    const bottom = subtitleBottom(STAGE, letterboxed, {
      controlsVisible: false,
      controlsHeight: 0,
    });
    // The old native rendering was at 0: this is the bar (54.5) plus the inset.
    expect(bottom).toBeGreaterThan(barUnder);
    expect(bottom).toBeCloseTo(92.9, 6);
  });

  it('rises above the control bar while the controls are visible', () => {
    expect(
      subtitleBottom(STAGE, letterboxed, {
        controlsVisible: true,
        controlsHeight: 96,
      }),
    ).toBeCloseTo(96 + CUE_CONTROL_GAP_PX, 6);
  });

  it('does not move a cue that already sits above a small control bar', () => {
    const hidden = subtitleBottom(STAGE, letterboxed, {
      controlsVisible: false,
      controlsHeight: 0,
    });
    expect(
      subtitleBottom(STAGE, letterboxed, {
        controlsVisible: true,
        controlsHeight: 10,
      }),
    ).toBeCloseTo(hidden, 6);
  });

  it('ignores a nonsensical control height', () => {
    const hidden = subtitleBottom(STAGE, letterboxed, {
      controlsVisible: false,
      controlsHeight: 999,
    });
    expect(hidden).toBeCloseTo(92.9, 6);
    expect(
      subtitleBottom(STAGE, letterboxed, {
        controlsVisible: true,
        controlsHeight: Number.NaN,
      }),
    ).toBeCloseTo(hidden, 6);
  });

  it('uses the stage while the picture is not known yet', () => {
    const unknown = pictureRect(STAGE, { width: 0, height: 0 });
    expect(
      subtitleBottom(STAGE, unknown, {
        controlsVisible: false,
        controlsHeight: 0,
      }),
    ).toBeCloseTo(STAGE.height * CUE_INSET_RATIO, 6);
  });

  it('stays sane in a tiny stage', () => {
    const tiny = { width: 100, height: 40 };
    const picture = pictureRect(tiny, WIDE_FILM);
    // 96x40 px picture in a 100x40 stage: the 24 px floor is capped to the
    // picture height so the cue never leaves the picture.
    expect(
      subtitleBottom(tiny, picture, {
        controlsVisible: false,
        controlsHeight: 0,
      }),
    ).toBeCloseTo(CUE_MIN_INSET_PX, 6);
    // A control bar taller than the stage cannot push the cue off it.
    expect(
      subtitleBottom(tiny, picture, {
        controlsVisible: true,
        controlsHeight: 30,
      }),
    ).toBeCloseTo(tiny.height, 6);
    // No stage at all: no NaN, no negative offset.
    expect(
      subtitleBottom(
        { width: Number.NaN, height: Number.NaN },
        { left: 0, top: 0, width: Number.NaN, height: Number.NaN },
        { controlsVisible: true, controlsHeight: 96 },
      ),
    ).toBe(0);
  });
});

describe('subtitleMaxWidth', () => {
  it('uses most of the picture width, not of the stage', () => {
    expect(
      subtitleMaxWidth(pictureRect(STAGE, { width: 640, height: 480 })),
    ).toBeCloseTo(998.6666667 * CUE_MAX_WIDTH_RATIO, 6);
    expect(subtitleMaxWidth(pictureRect(STAGE, WIDE_FILM))).toBeCloseTo(
      1536 * CUE_MAX_WIDTH_RATIO,
      6,
    );
  });

  it('is zero when nothing is known yet', () => {
    expect(subtitleMaxWidth({ left: 0, top: 0, width: 0, height: 0 })).toBe(0);
    expect(
      subtitleMaxWidth({ left: 0, top: 0, width: Number.NaN, height: 0 }),
    ).toBe(0);
  });
});
