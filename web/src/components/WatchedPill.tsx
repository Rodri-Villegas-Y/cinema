import { WATCHED_PILL_LABEL } from '../lib/watched';

/**
 * The eye pill of a poster (S19): the movie was watched. Purely presentational
 * — the screen decides whether the movie is watched, this only draws it.
 */
export function WatchedPill({ className = '' }: { className?: string }) {
  return (
    <span
      className={`watched${className ? ` ${className}` : ''}`}
      title={WATCHED_PILL_LABEL}
    >
      <span className="watched__icon" aria-hidden="true">
        👁
      </span>
      {WATCHED_PILL_LABEL}
    </span>
  );
}
