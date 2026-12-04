import { watchedToggle } from '../lib/watched';

interface WatchedToggleProps {
  watched: boolean;
  title: string;
  onToggle: () => void;
  /** The mark is being written: the button waits. */
  busy?: boolean;
  /** `icon` is the round eye on a Browse poster; `button` the Detail action. */
  variant?: 'icon' | 'button';
  className?: string;
}

/**
 * "Mark as watched" / "Watched" (S19). `aria-pressed` carries the state, so a
 * screen reader (and a test) reads the same thing the eye + label show; the
 * label is the action in the approved `04-detail.html`.
 */
export function WatchedToggle({
  watched,
  title,
  onToggle,
  busy = false,
  variant = 'button',
  className = '',
}: WatchedToggleProps) {
  const toggle = watchedToggle(watched, title);

  if (variant === 'icon') {
    return (
      <button
        type="button"
        className={`libtoggle card__toggle watchtoggle ${className}`.trim()}
        aria-pressed={toggle.pressed}
        aria-label={toggle.ariaLabel}
        title={toggle.ariaLabel}
        disabled={busy}
        onClick={(event) => {
          // The card underneath opens the movie; the toggle must not.
          event.stopPropagation();
          onToggle();
        }}
      >
        <svg
          className="icon-svg"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </button>
    );
  }

  return (
    <button
      type="button"
      className="btn btn--ghost btn--xl btn--watched"
      aria-pressed={toggle.pressed}
      aria-label={toggle.ariaLabel}
      disabled={busy}
      onClick={onToggle}
      title={`${toggle.glyph} ${toggle.ariaLabel}`}
    >
      <span className="btn__icon" aria-hidden="true">
        {toggle.glyph}
      </span>
      {toggle.label}
    </button>
  );
}
