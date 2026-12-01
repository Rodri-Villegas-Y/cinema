/**
 * Clock formatting for the player controls.
 *
 * Positions read `m:ss` and grow to `h:mm:ss` past an hour. hls.js reports
 * `Infinity`/`NaN` for the duration until a manifest is parsed, so the
 * duration formatter gets its own placeholder instead of a fake `0:00`.
 */

const SECONDS_PER_HOUR = 3_600;
const SECONDS_PER_MINUTE = 60;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** `m:ss`, or `h:mm:ss` past an hour; invalid input reads `0:00`. */
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  // Drop fractions: a position of 59.9 s is still 0:59.
  const total = Math.floor(seconds);
  const hours = Math.floor(total / SECONDS_PER_HOUR);
  const minutes = Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const rest = total % SECONDS_PER_MINUTE;
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(rest)}`;
  return `${minutes}:${pad(rest)}`;
}

/** Same as `formatTime`, but `--:--` while the duration is still unknown. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  return formatTime(seconds);
}
