import { describe, it, expect } from 'vitest';
import {
  AC3_TYPES,
  HEVC_TYPES,
  choosePlayerMode,
  deliveryShift,
  detectCapabilities,
} from '../src/lib/playback';

describe('detectCapabilities', () => {
  it('detects nothing when the browser claims nothing', () => {
    expect(detectCapabilities(() => false)).toEqual({
      hevc: false,
      ac3: false,
    });
  });

  it('detects HEVC Main and AC-3', () => {
    const types = new Set([
      'video/mp4; codecs="hvc1.1.6.L120.90"',
      'audio/mp4; codecs="ac-3"',
    ]);
    expect(detectCapabilities((type) => types.has(type))).toEqual({
      hevc: true,
      ac3: true,
    });
  });

  it('accepts HEVC Main10 and E-AC-3 as the second claim', () => {
    const types = new Set([
      'video/mp4; codecs="hvc1.2.4.L120.90"',
      'audio/mp4; codecs="ec-3"',
    ]);
    expect(detectCapabilities((type) => types.has(type))).toEqual({
      hevc: true,
      ac3: true,
    });
  });

  it('does not treat an unrelated codec as HEVC or AC-3', () => {
    const types = new Set([
      'video/mp4; codecs="avc1.640033"',
      'audio/mp4; codecs="mp4a.40.2"',
    ]);
    expect(detectCapabilities((type) => types.has(type))).toEqual({
      hevc: false,
      ac3: false,
    });
  });

  it('only asks about the documented claim types', () => {
    const asked: string[] = [];
    detectCapabilities((type) => {
      asked.push(type);
      return false;
    });
    expect(asked).toEqual([...HEVC_TYPES, ...AC3_TYPES]);
  });
});

describe('choosePlayerMode', () => {
  it('prefers hls.js when MSE is available', () => {
    expect(
      choosePlayerMode({
        delivery: 'hls',
        hlsSupported: true,
        nativeHls: true,
      }),
    ).toBe('hls.js');
    expect(
      choosePlayerMode({
        delivery: 'hls',
        hlsSupported: true,
        nativeHls: false,
      }),
    ).toBe('hls.js');
  });

  it('falls back to native HLS', () => {
    expect(
      choosePlayerMode({
        delivery: 'hls',
        hlsSupported: false,
        nativeHls: true,
      }),
    ).toBe('native');
  });

  it('reports unsupported when neither path exists', () => {
    expect(
      choosePlayerMode({
        delivery: 'hls',
        hlsSupported: false,
        nativeHls: false,
      }),
    ).toBe('unsupported');
  });

  it('plays a direct stream natively, with or without MSE (T9d)', () => {
    for (const hlsSupported of [true, false]) {
      for (const nativeHls of [true, false]) {
        expect(
          choosePlayerMode({ delivery: 'direct', hlsSupported, nativeHls }),
        ).toBe('direct');
      }
    }
  });
});

describe('delivery shift', () => {
  it('never shifts cues for a direct stream (file time = media time)', () => {
    expect(deliveryShift('direct')).toBe(0);
    expect(deliveryShift('hls')).toBeNull();
  });
});
