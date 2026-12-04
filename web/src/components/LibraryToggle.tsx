import { libraryToggle } from '../lib/library';

interface LibraryToggleProps {
  /** True when the movie is in the library (either shape of the toggle). */
  inLibrary: boolean;
  /** Movie title, used in the accessible name (S6). */
  title: string;
  onToggle: () => void;
  /**
   * `icon` is the round +/✓ on a poster (Browse cards), `button` is the wide
   * action of the Detail screen.
   */
  variant?: 'icon' | 'button';
  className?: string;
  busy?: boolean;
}

/**
 * "Add to library" / "Remove from library" (S6). It is independent of the
 * download: adding only latches the movie into the library. The accessible
 * name says exactly which action the tap performs, so the glyph is never the
 * only signal.
 */
export function LibraryToggle({
  inLibrary,
  title,
  onToggle,
  variant = 'icon',
  className = '',
  busy = false,
}: LibraryToggleProps) {
  const toggle = libraryToggle(inLibrary, title);
  const extra = variant === 'button' ? 'libtoggle--wide btn btn--ghost' : '';
  return (
    <button
      type="button"
      className={`libtoggle ${extra} ${className}`.trim()}
      aria-pressed={toggle.pressed}
      aria-label={toggle.label}
      title={toggle.label}
      disabled={busy}
      onClick={(event) => {
        // The card underneath opens the movie; the toggle must not.
        event.stopPropagation();
        onToggle();
      }}
    >
      {variant === 'icon' && !inLibrary ? (
        <svg
          className="icon-svg"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        >
          <path d="M12 4.5v15M4.5 12h15" />
        </svg>
      ) : (
        <span className="libtoggle__glyph" aria-hidden="true">
          {toggle.glyph}
        </span>
      )}
      {variant === 'button' && (
        <span>{inLibrary ? 'In library' : 'Add to library'}</span>
      )}
    </button>
  );
}
