/**
 * Progress-bar geometry for the player.
 *
 * Clicking or dragging on the bar has to become a seek position, and the bar
 * has to draw two widths: what has played and how much is buffered. hls.js
 * only knows a finite duration once a manifest is parsed, so every helper
 * degrades to "no seek, no fill" instead of producing `NaN` widths.
 *
 * Pure: the component only supplies numbers from a pointer event and from the
 * video element's `TimeRanges`.
 */

export interface TrackGeometry {
  /** Pointer position in viewport coordinates (a `pointermove.clientX`). */
  clientX: number;
  /** Left edge of the bar in viewport coordinates. */
  trackLeft: number;
  /** Width of the bar in CSS px. */
  trackWidth: number;
  /** The stream duration, possibly not finite yet. */
  duration: number;
}

export interface TimeRange {
  start: number;
  end: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function knownDuration(duration: number): boolean {
  return Number.isFinite(duration) && duration > 0;
}

/**
 * Seek target for a pointer on the bar: clamped to the bar and to the stream,
 * so a drag that leaves the bar arrives at 0 s or the end instead of nowhere.
 */
export function timeAtPointer(track: TrackGeometry): number {
  const { clientX, trackLeft, trackWidth, duration } = track;
  if (!knownDuration(duration) || !(trackWidth > 0)) return 0;
  const ratio = clamp((clientX - trackLeft) / trackWidth, 0, 1);
  return ratio * duration;
}

/** Played share of the bar (0..1); 0 while the duration is unknown. */
export function fractionAtTime(seconds: number, duration: number): number {
  if (!knownDuration(duration)) return 0;
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return clamp(seconds / duration, 0, 1);
}

/**
 * End of the buffered range the playhead sits in, as a share of the bar.
 * 0 when that gap has not been buffered at all.
 */
export function bufferedFraction(
  ranges: TimeRange[],
  currentTime: number,
  duration: number,
): number {
  if (!knownDuration(duration) || ranges.length === 0) return 0;
  const range = ranges.find(
    (candidate) =>
      currentTime >= candidate.start && currentTime <= candidate.end,
  );
  if (!range) return 0;
  return fractionAtTime(range.end, duration);
}

export interface BarFractions {
  played: number;
  buffered: number;
}

/** The two widths the bar draws; the buffer is never behind the playhead. */
export function barFractions(
  currentTime: number,
  ranges: TimeRange[],
  duration: number,
): BarFractions {
  const played = fractionAtTime(currentTime, duration);
  const buffered = bufferedFraction(ranges, currentTime, duration);
  return { played, buffered: Math.max(played, buffered) };
}

/** Skip target, clamped to `[0, duration]` (`±10 s` / `±30 s` buttons). */
export function skipTime(
  currentTime: number,
  deltaSeconds: number,
  duration: number,
): number {
  const target = Math.max(0, currentTime + deltaSeconds);
  if (!Number.isFinite(duration) || duration <= 0) return target;
  return Math.min(target, duration);
}
