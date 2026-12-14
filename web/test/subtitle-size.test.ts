import { describe, it, expect } from 'vitest';
import {
  CUE_FONT_RATIO,
  CUE_PHONE_MIN_PX,
  cueFontSize,
} from '../src/lib/subtitle-size';

describe('cueFontSize', () => {
  it('keeps the TV scale: 4.6 % of a 626 px picture at a 20 px root', () => {
    expect(cueFontSize(626.4, 20, false)).toBeCloseTo(626.4 * CUE_FONT_RATIO, 6);
  });

  it('keeps the TV floor and ceiling (1.2rem / 2.2rem) off the phone', () => {
    expect(cueFontSize(100, 20, false)).toBe(24);
    expect(cueFontSize(2000, 20, false)).toBe(44);
  });

  it('follows the picture proportion on a 360 px phone instead of the TV floor', () => {
    // 305.6 px wide stage -> 171.9 px tall 16:9 picture: ~7.9 px by ratio.
    const size = cueFontSize(171.9, 16, true);
    expect(size).toBe(CUE_PHONE_MIN_PX);
    expect(size).toBeLessThan(14);
  });

  it('is proportional once the phone picture is tall enough (landscape)', () => {
    expect(cueFontSize(300, 16, true)).toBeCloseTo(300 * CUE_FONT_RATIO, 6);
  });

  it('never passes the 2.2rem ceiling on the phone', () => {
    expect(cueFontSize(5000, 16, true)).toBeCloseTo(35.2, 6);
  });

  it('falls back to the floor for a missing or broken picture height', () => {
    expect(cueFontSize(Number.NaN, 20, false)).toBe(24);
    expect(cueFontSize(0, 16, true)).toBe(CUE_PHONE_MIN_PX);
  });
});
