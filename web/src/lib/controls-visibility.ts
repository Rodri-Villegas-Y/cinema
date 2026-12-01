/**
 * When the player overlay may fade away.
 *
 * The TV remote is a mouse pointer and sends no key events, so the controls
 * must never need a key to come back: they show on any pointer activity and
 * disappear after a few seconds of stillness while the video plays. They stay
 * up whenever hiding them would strand the viewer — paused, loading or on
 * error — and while the pointer rests on the controls themselves.
 *
 * Pure, so the timing rules are testable without a browser.
 */

/** Inactivity window before the overlay fades out during playback. */
export const CONTROLS_HIDE_AFTER_MS = 3_000;

export interface ControlsVisibilityInput {
  /** The video is actually playing (not paused, loading or failed). */
  playing: boolean;
  /** Timestamp of the last pointer/touch activity. */
  lastActivityMs: number;
  /** Timestamp used to evaluate the idle window. */
  nowMs: number;
  /** The pointer sits on the controls, so they must not vanish. */
  pointerOverControls: boolean;
  hideAfterMs: number;
}

export function controlsVisible(input: ControlsVisibilityInput): boolean {
  // Paused, buffering or failed: the controls are the only way forward.
  if (!input.playing) return true;
  // The pointer is on the controls: hiding them would move the target away.
  if (input.pointerOverControls) return true;

  const { lastActivityMs, nowMs, hideAfterMs } = input;
  // A bogus clock (or one that stepped back) is no reason to hide anything.
  if (!Number.isFinite(lastActivityMs) || !Number.isFinite(nowMs)) return true;
  const idleMs = nowMs - lastActivityMs;
  if (idleMs < 0) return true;

  return idleMs < hideAfterMs;
}
