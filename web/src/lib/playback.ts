/**
 * What this browser claims it can play.
 *
 * The backend turns these flags into a Jellyfin `DeviceProfile` (it decides
 * remux vs transcode for *this* client, see docs/ARCHITECTURE.md). The claim
 * comes from `MediaSource.isTypeSupported`, which is a claim and not proof —
 * the player still shows the stream error if the TV refuses it.
 *
 * Detection is a pure function with `isTypeSupported` injected, so the TV's
 * exact answers can be tested without a real MediaSource.
 */

export interface PlaybackCapabilities {
  /** HEVC Main or Main10. */
  hevc: boolean;
  /** AC-3 or E-AC-3. */
  ac3: boolean;
}

/** HEVC Main first, then Main10 — the 10-bit claim T9 verifies on the TV. */
export const HEVC_TYPES = [
  'video/mp4; codecs="hvc1.1.6.L120.90"',
  'video/mp4; codecs="hvc1.2.4.L120.90"',
] as const;

/** AC-3 first, then E-AC-3. */
export const AC3_TYPES = [
  'audio/mp4; codecs="ac-3"',
  'audio/mp4; codecs="ec-3"',
] as const;

export function detectCapabilities(
  isTypeSupported: (type: string) => boolean,
): PlaybackCapabilities {
  const claims = (type: string) => isTypeSupported(type);
  return {
    hevc: HEVC_TYPES.some(claims),
    ac3: AC3_TYPES.some(claims),
  };
}

/**
 * The browser's own answer. Without MSE (or in a test) nothing is claimed,
 * which asks the backend for the safest profile (H.264 + AAC).
 */
export function detectBrowserCapabilities(): PlaybackCapabilities {
  const source = typeof MediaSource === 'undefined' ? null : MediaSource;
  if (!source) return { hevc: false, ac3: false };
  return detectCapabilities((type) => source.isTypeSupported(type));
}

export type PlayerMode = 'direct' | 'hls.js' | 'native' | 'unsupported';

/** How the backend feeds this player: original file, or Jellyfin's HLS. */
export type PlaybackDelivery = 'direct' | 'hls';

/**
 * How to feed the stream to the video element.
 *
 * `direct` (T9d) is the original file over HTTP Range: the element alone plays
 * it, so hls.js must not be involved at all. For HLS, hls.js needs MSE and
 * browsers without it (older iOS/Safari) play HLS natively. Neither → the
 * screen can only say so, never pretend to play.
 */
export function choosePlayerMode(options: {
  delivery: PlaybackDelivery;
  hlsSupported: boolean;
  nativeHls: boolean;
}): PlayerMode {
  if (options.delivery === 'direct') return 'direct';
  if (options.hlsSupported) return 'hls.js';
  return options.nativeHls ? 'native' : 'unsupported';
}

/**
 * The cue shift a delivery mode forces (`null` = let the timeline map decide).
 *
 * A direct stream IS the original file, so `currentTime` is the file's own time
 * and no shift can ever apply (T9d, L33). HLS keeps the T10f mapping: hls.js
 * re-bases the media timeline after a seek.
 */
export function deliveryShift(delivery: PlaybackDelivery): number | null {
  return delivery === 'direct' ? 0 : null;
}
