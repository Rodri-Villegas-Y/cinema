import { describe, it, expect } from 'vitest';
import { cueFontSize } from '../src/lib/subtitle-size';
import { PHONE_QUERY } from '../src/lib/use-phone';

/** The CSS rule this helper replaced: clamp(1.2rem, h * 0.046, 2.2rem). */
const oldClamp = (h: number, root: number) =>
  Math.min(2.2 * root, Math.max(1.2 * root, h * 0.046));

describe('TV/PC cue size is unchanged', () => {
  it('equals the old CSS clamp at roots 20/17/16', () => {
    for (const root of [20, 17, 16]) {
      for (let h = 0; h <= 1400; h += 3.7) {
        expect(cueFontSize(h, root, false)).toBeCloseTo(oldClamp(h, root), 9);
      }
    }
  });

  it('keeps the 24 px floor, the ratio and the 44 px ceiling', () => {
    expect(cueFontSize(521.6, 20, false)).toBe(24);
    expect(cueFontSize(600, 20, false)).toBeCloseTo(27.6, 6);
    expect(cueFontSize(956.6, 20, false)).toBe(44);
  });
});

describe('phone mode', () => {
  it('uses the 12 px floor, the ratio above it and the 2.2rem ceiling', () => {
    expect(cueFontSize(171.9, 16, true)).toBe(12);
    expect(cueFontSize(300, 16, true)).toBeCloseTo(13.8, 6);
    expect(cueFontSize(5000, 16, true)).toBeCloseTo(35.2, 6);
  });

  it('stays finite for a degenerate picture height', () => {
    for (const h of [Number.NaN, Infinity, -50, 0]) {
      expect(Number.isFinite(cueFontSize(h, 16, true))).toBe(true);
    }
  });

  it('PHONE_QUERY matches the breakpoint pair in styles.css', () => {
    expect(PHONE_QUERY).toBe(
      '(max-width: 600px), (max-height: 500px) and (pointer: coarse)',
    );
  });
});
