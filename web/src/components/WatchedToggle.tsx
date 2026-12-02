import { watchedToggle } from '../lib/watched';

interface WatchedToggleProps {
  watched: boolean;
  title: string;
  onToggle: () => void;
  /** The mark is being written: the button waits. */
  busy?: boolean;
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
}: WatchedToggleProps) {
  const toggle = watchedToggle(watched, title);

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
