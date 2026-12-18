import { describe, it, expect } from 'vitest';
import {
  AC3_TYPES,
  HEVC_TYPES,
  choosePlayerMode,
  deliveryShift,
  detectCapabilities,
  fallbackResumePlaying,
  shouldFallbackToHls,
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

describe('direct playback fallback', () => {
  it('renegotiates once with HLS when direct playback is rejected', () => {
    expect(
      shouldFallbackToHls({ delivery: 'direct', fallbackUsed: false }),
    ).toBe(true);
  });

  it('never loops: a rejection after the fallback stays a failure', () => {
    expect(
      shouldFallbackToHls({ delivery: 'direct', fallbackUsed: true }),
    ).toBe(false);
  });

  it('does not fall back from HLS itself', () => {
    expect(shouldFallbackToHls({ delivery: 'hls', fallbackUsed: false })).toBe(
      false,
    );
    expect(shouldFallbackToHls({ delivery: 'hls', fallbackUsed: true })).toBe(
      false,
    );
  });
});

describe('direct fallback autoplay', () => {
  it('plays after an initial direct failure even if playback never started', () => {
    expect(
      fallbackResumePlaying({
        priorPlaying: null,
        pausedByUser: false,
        ended: false,
      }),
    ).toBe(true);
  });

  it('keeps an intentional pause', () => {
    expect(
      fallbackResumePlaying({
        priorPlaying: null,
        pausedByUser: true,
        ended: false,
      }),
    ).toBe(false);
    expect(
      fallbackResumePlaying({
        priorPlaying: true,
        pausedByUser: true,
        ended: false,
      }),
    ).toBe(false);
  });

  it('honors a paused state captured before an audio switch', () => {
    expect(
      fallbackResumePlaying({
        priorPlaying: false,
        pausedByUser: false,
        ended: false,
      }),
    ).toBe(false);
  });

  it('does not autoplay an ended stream', () => {
    expect(
      fallbackResumePlaying({
        priorPlaying: true,
        pausedByUser: false,
        ended: true,
      }),
    ).toBe(false);
  });
});
