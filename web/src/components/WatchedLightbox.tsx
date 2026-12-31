import { useEffect, useRef, type ReactNode } from 'react';
import type { MovieDetails, MovieDirector, WatchedFilm } from '../lib/api';
import { posterUrl } from '../lib/images';
import {
  castInitials,
  formatRuntime,
  originalTitleLine,
} from '../lib/movie-details';
import { movieHref } from '../lib/routes';
import { Synopsis } from './Synopsis';

interface WatchedLightboxProps {
  film: WatchedFilm;
  onClose: () => void;
  /** Client-side navigation to the movie's detail (falls back to the href). */
  onGoToMovie?: (film: WatchedFilm) => void;
  /** The Detail screen's cast photos; the names stand in until it is ready. */
  castRow?: ReactNode;
  /** The full movie, once loaded: original title, synopsis, director ids. */
  details?: MovieDetails | null;
  /** Opens Browse filtered by a director. */
  onDirector?: (person: MovieDirector) => void;
}

/**
 * The native `<dialog>` opened when a watched piece is clicked (T2/S3).
 * The overview's facts show at once; the original title, synopsis, director
 * links and cast photos join when the movie's details arrive (S7, S9). Escape,
 * a backdrop click and the corner button dismiss it.
 */
export function WatchedLightbox({
  film,
  onClose,
  onGoToMovie,
  onDirector,
  castRow = null,
  details = null,
}: WatchedLightboxProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    return () => {
      if (dialog.open) {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
      }
    };
  }, []);

  const poster = posterUrl(film.posterPath);
  const initials = castInitials(film.title) || '?';
  const runtime = formatRuntime(film.runtime);
  const meta = [
    film.year === null ? null : String(film.year),
    runtime,
    film.country,
    film.rating === null ? null : `★ ${film.rating.toFixed(1)} / 10`,
  ].filter((part): part is string => part !== null && part !== '');
  const originalTitle =
    details === null
      ? null
      : originalTitleLine(film.title, details.originalTitle);
  const directors = details?.directors ?? [];
  const cast = film.cast.length > 0 ? film.cast.join(', ') : '—';

  return (
    <dialog
      ref={dialogRef}
      className="watchlb"
      aria-labelledby="watchlb-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button
        type="button"
        className="btn btn--ghost watchlb__close"
        onClick={onClose}
        aria-label="Close poster"
      >
        ✕
      </button>
      <div className="watchlb__grid">
        <div className="watchlb__poster">
          {poster ? (
            <img src={poster} alt={`${film.title} poster`} />
          ) : (
            <span
              className="watchlb__fallback"
              role="img"
              aria-label={`No poster for ${film.title}`}
            >
              <span className="watchlb__initials" aria-hidden="true">
                {initials}
              </span>
              <span className="card__placeholder">No poster</span>
            </span>
          )}
        </div>
        <div className="watchlb__info">
          <h2 className="watchlb__title" id="watchlb-title">
            {film.title}
          </h2>
          {originalTitle !== null && (
            <p className="watchlb__meta">{originalTitle}</p>
          )}
          {meta.length > 0 && (
            <p className="watchlb__meta">{meta.join(' · ')}</p>
          )}
          {film.genres.length > 0 && (
            <ul className="watchlb__genres" aria-label="Genres">
              {film.genres.map((genre) => (
                <li key={genre} className="genrechip">
                  {genre}
                </li>
              ))}
            </ul>
          )}
          {details !== null && details.overview !== '' && (
            <Synopsis text={details.overview} />
          )}
          <dl className="watchlb__facts">
            <div>
              <dt>{film.directors.length === 1 ? 'Director' : 'Directors'}</dt>
              <dd>
                {directors.length > 0
                  ? directors.map((person, index) => (
                      <span key={person.id}>
                        {index > 0 && ', '}
                        <button
                          type="button"
                          className="linkbtn"
                          onClick={() => onDirector?.(person)}
                        >
                          {person.name}
                        </button>
                      </span>
                    ))
                  : film.directors.join(', ') || '—'}
              </dd>
            </div>
            {castRow === null && (
              <div>
                <dt>Cast</dt>
                <dd>{cast}</dd>
              </div>
            )}
          </dl>
          <div className="watchlb__actions">
            <a
              className="btn btn--primary"
              href={movieHref(film.tmdbId)}
              onClick={(event) => {
                if (onGoToMovie) {
                  event.preventDefault();
                  onGoToMovie(film);
                }
              }}
            >
              Go to movie
            </a>
          </div>
        </div>
        {castRow !== null && <div className="watchlb__cast">{castRow}</div>}
      </div>
    </dialog>
  );
}
