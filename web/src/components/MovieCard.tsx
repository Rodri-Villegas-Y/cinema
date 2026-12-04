import type { Movie } from '../lib/api';
import { posterUrl } from '../lib/images';
import { movieHref } from '../lib/routes';
import { navigate } from '../lib/use-route';
import { LibraryToggle } from './LibraryToggle';
import { WatchedPill } from './WatchedPill';
import { WatchedToggle } from './WatchedToggle';

interface MovieCardProps {
  movie: Movie;
  /** True when the movie is in the library (S6): pill + `✓` toggle. */
  inLibrary?: boolean;
  /** True when the movie was marked watched (S19): eye pill on the poster. */
  watched?: boolean;
  /** Present → the card offers the +/✓ library toggle (Browse). */
  onToggleLibrary?: () => void;
  /** The toggle waits while an add/remove is in flight. */
  toggleBusy?: boolean;
  /** Present → the card offers the eye toggle to mark watched / unwatched. */
  onToggleWatched?: () => void;
  /** The watched toggle waits while its mark is being written. */
  watchedBusy?: boolean;
}

/**
 * One clickable poster. The poster area is a real `<button>` (the TV remote
 * only clicks, so it must be a single large hit target) and the library
 * toggle is a sibling button on top of it, never a nested one (S6).
 */
export function MovieCard({
  movie,
  inLibrary = false,
  watched = false,
  onToggleLibrary,
  toggleBusy = false,
  onToggleWatched,
  watchedBusy = false,
}: MovieCardProps) {
  const poster = posterUrl(movie.posterPath);
  const year = movie.year ?? '—';

  return (
    <div className={`card${inLibrary ? ' card--library' : ''}`}>
      <button
        type="button"
        className="card__open"
        onClick={() => navigate(movieHref(movie.id))}
        title={movie.title}
        aria-label={`Open ${movie.title}`}
      >
        <span className="card__poster">
          {poster ? (
            <img src={poster} alt="" loading="lazy" decoding="async" />
          ) : (
            <span className="card__placeholder">No poster</span>
          )}
          {watched && <WatchedPill className="card__watched" />}
        </span>
        <span className="card__title">{movie.title}</span>
        <span className="card__meta">{year}</span>
      </button>

      {onToggleLibrary && (
        <LibraryToggle
          inLibrary={inLibrary}
          title={movie.title}
          onToggle={onToggleLibrary}
          busy={toggleBusy}
          className="card__toggle"
        />
      )}

      {onToggleWatched && (
        <WatchedToggle
          variant="icon"
          watched={watched}
          title={movie.title}
          onToggle={onToggleWatched}
          busy={watchedBusy}
          className="card__watchtoggle"
        />
      )}
    </div>
  );
}
