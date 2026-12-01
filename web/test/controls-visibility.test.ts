import { describe, it, expect } from 'vitest';
import {
  CONTROLS_HIDE_AFTER_MS,
  controlsVisible,
  type ControlsVisibilityInput,
} from '../src/lib/controls-visibility';

function input(
  overrides: Partial<ControlsVisibilityInput> = {},
): ControlsVisibilityInput {
  return {
    playing: true,
    lastActivityMs: 1_000,
    nowMs: 1_000,
    pointerOverControls: false,
    hideAfterMs: CONTROLS_HIDE_AFTER_MS,
    ...overrides,
  };
}

describe('controlsVisible', () => {
  it('keeps the controls up whenever the video is paused', () => {
    expect(
      controlsVisible(input({ playing: false, nowMs: 1_000 + 60 * 60 * 1000 })),
    ).toBe(true);
  });

  it('keeps the controls up while the pointer is over them', () => {
    expect(
      controlsVisible(
        input({ pointerOverControls: true, nowMs: 1_000 + 60_000 }),
      ),
    ).toBe(true);
  });

  it('shows the controls right after pointer activity', () => {
    expect(
      controlsVisible(input({ nowMs: 1_000 + CONTROLS_HIDE_AFTER_MS - 1 })),
    ).toBe(true);
  });

  it('hides the controls exactly at the inactivity limit', () => {
    expect(
      controlsVisible(input({ nowMs: 1_000 + CONTROLS_HIDE_AFTER_MS })),
    ).toBe(false);
  });

  it('hides the controls long after the last activity while playing', () => {
    expect(controlsVisible(input({ nowMs: 1_000 + 30_000 }))).toBe(false);
  });

  it('honours a custom hide delay', () => {
    const early = input({ hideAfterMs: 500, nowMs: 1_500 });
    expect(controlsVisible(early)).toBe(false);
    expect(controlsVisible({ ...early, nowMs: 1_499 })).toBe(true);
  });

  it('never hides on a bogus clock (clock skew, non-finite values)', () => {
    expect(controlsVisible(input({ nowMs: 500 }))).toBe(true);
    expect(controlsVisible(input({ nowMs: Number.NaN }))).toBe(true);
    expect(controlsVisible(input({ lastActivityMs: Number.NaN }))).toBe(true);
  });

  it('exposes the ~3 s inactivity window', () => {
    expect(CONTROLS_HIDE_AFTER_MS).toBe(3_000);
  });
});
