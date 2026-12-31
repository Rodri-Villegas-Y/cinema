import type { WatchedFilm } from '../lib/api';
import { posterUrl } from '../lib/images';
import { castInitials } from '../lib/movie-details';
import { WatchedPill } from './WatchedPill';

interface WatchedPieceProps {
  film: WatchedFilm;
  /** Opens the lightbox, receiving the piece button so focus can return. */
  onOpen?: (trigger: HTMLButtonElement) => void;
}

/**
 * One piece of a watched decade shelf (T2/S3, S5). A single DOM carries both
 * theme variants: Classic (the default) shows a film frame and Videoclub
 * turns the same piece into a cassette, decided by CSS with
 * `[data-theme='videoclub']`.
 */
export function WatchedPiece({ film, onOpen }: WatchedPieceProps) {
  const poster = posterUrl(film.posterPath);
  const initials = castInitials(film.title) || '?';
  const label = `Open poster for ${film.title}${
    film.year !== null ? ` (${film.year})` : ''
  }`;

  return (
    <button
      type="button"
      className="watchpiece"
      data-tmdb-id={film.tmdbId}
      aria-label={label}
      onClick={(event) => onOpen?.(event.currentTarget)}
    >
      {/* Videoclub: cassette shell (shown by themes.css). */}
      <span className="watchpiece__cassette" aria-hidden="true">
        <span className="watchpiece__cassette-flap" />
        <span className="watchpiece__cassette-screws" />
        <span className="watchpiece__cassette-reels" />
      </span>
      {/* Classic: film frame and sprocket edges (shown by styles.css). */}
      <span className="watchpiece__film" aria-hidden="true">
        <span className="watchpiece__sprockets" />
      </span>
      <span className="watchpiece__cover">
        {poster ? (
          <img src={poster} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="watchpiece__fallback" role="img" aria-label="No poster">
            <span className="watchpiece__initials" aria-hidden="true">
              {initials}
            </span>
            <span className="card__placeholder">No poster</span>
          </span>
        )}
      </span>
      <span className="watchpiece__label">
        <span className="watchpiece__name">{film.title}</span>
        <span className="watchpiece__year">{film.year ?? '—'}</span>
      </span>
      <WatchedPill className="watchpiece__eye" />
    </button>
  );
}
