/**
 * Debug aid published by the player (T10f, L32).
 *
 * `window.__cinemaSubtitleDebug()` answers what the player believes the timing
 * is right now, so a real TV/browser can be checked for subtitle drift after a
 * seek without attaching a debugger: `fileTime - currentTime` is the shift
 * hls.js applied to the fragment under the playhead.
 */
interface CinemaSubtitleDebug {
  /** How the stream is fed: the original file (shift 0) or HLS. */
  delivery: 'direct' | 'hls';
  /** The element's own clock: hls.js' media timeline, in seconds. */
  currentTime: number;
  /** Seconds added to media time to reach the subtitle file's timeline. */
  shift: number;
  /** `currentTime + shift`: the time cues are chosen at. */
  fileTime: number;
  /** Text of the cues on screen right now. */
  activeCues: string[];
}

interface Window {
  __cinemaSubtitleDebug?: () => CinemaSubtitleDebug | null;
}
