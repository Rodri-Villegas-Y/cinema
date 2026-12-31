import type { WatchedFilm } from '../lib/api';
import { posterUrl } from '../lib/images';
import { castInitials } from '../lib/movie-details';

interface WatchedPieceProps {
  film: WatchedFilm;
  /** Opens the lightbox, receiving the piece button so focus can return. */
  onOpen?: (trigger: HTMLButtonElement) => void;
}

/** One movie of a watched year shelf: just its poster, in both themes (S9). */
export function WatchedPiece({ film, onOpen }: WatchedPieceProps) {
  const poster = posterUrl(film.posterPath);
  const initials = castInitials(film.title) || '?';
  const name = `${film.title}${film.year !== null ? ` (${film.year})` : ''}`;

  return (
    <button
      type="button"
      className="watchpiece"
      data-tmdb-id={film.tmdbId}
      aria-label={`Open poster for ${name}`}
      title={name}
      onClick={(event) => onOpen?.(event.currentTarget)}
    >
      <span className="watchpiece__cover">
        {poster ? (
          <img src={poster} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="watchpiece__fallback" role="img" aria-label="No poster">
            <span className="watchpiece__initials" aria-hidden="true">
              {initials}
            </span>
            <span className="card__placeholder">{film.title}</span>
          </span>
        )}
      </span>
    </button>
  );
}
