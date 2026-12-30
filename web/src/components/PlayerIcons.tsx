/**
 * Inline SVG player icons.
 *
 * Inline so no icon dependency ships to the TV, `currentColor` so hover/focus
 * styling stays in CSS, and a single `player__icon` class so the size is one
 * legible rule (1.5rem in the control row at the reference 1536×749 viewport).
 */

interface IconProps {
  /** Extra class names for the rare icon that needs its own shape. */
  className?: string;
}

function iconClass(extra?: string): string {
  return extra ? `player__icon ${extra}` : 'player__icon';
}

export function PlayIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M8 4.5v15L20 12 8 4.5Z" fill="currentColor" />
    </svg>
  );
}

export function PauseIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6 4.5h4.2v15H6zM13.8 4.5H18v15h-4.2z" fill="currentColor" />
    </svg>
  );
}

export function SkipBackIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M11.5 4.5v15L2 12l9.5-7.5ZM21.5 4.5v15L12 12l9.5-7.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function SkipForwardIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M2.5 4.5v15L12 12 2.5 4.5ZM12.5 4.5v15L22 12l-9.5-7.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function VolumeOnIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 9h3.5L11 5v14L6.5 15H3V9Z" fill="currentColor" />
      <path
        d="M14.5 8.6a5 5 0 0 1 0 6.8M17.2 6a8.6 8.6 0 0 1 0 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function VolumeOffIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 9h3.5L11 5v14L6.5 15H3V9Z" fill="currentColor" />
      <path
        d="M14.8 9.2l5.4 5.6M20.2 9.2l-5.4 5.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function FullscreenIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function FullscreenExitIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Audio tracks: a waveform, deliberately unlike the volume speaker (which
 * means loudness) and the CC box (which means subtitles).
 */
export function AudioIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M2.6 12h2.4M7 7.4v9.2M11 4.6v14.8M15 8.2v7.6M18.4 10.4v3.2M21.4 12h-1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Subtitles: the closed-caption mark, drawn (no font dependency). */
export function SubtitlesIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="2.6"
        y="5"
        width="18.8"
        height="14"
        rx="2.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path
        d="M11 10.2a2.6 2.6 0 0 0-4.4 1.9 2.6 2.6 0 0 0 4.4 1.9M18.4 10.2a2.6 2.6 0 0 0-4.4 1.9 2.6 2.6 0 0 0 4.4 1.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Closes a player panel. */
export function CloseIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M6 6l12 12M18 6 6 18"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Marks the selected choice of a player panel. */
export function CheckIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M4.5 12.5l5 5 10-11"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Points back; `player__icon--forward` mirrors it. */
export function ChevronIcon({ className }: IconProps) {
  return (
    <svg
      className={iconClass(className)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M15 5 8 12l7 7"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
