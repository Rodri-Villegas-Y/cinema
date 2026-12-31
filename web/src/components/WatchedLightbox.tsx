import { useEffect, useRef, type ReactNode } from 'react';
import type { WatchedFilm } from '../lib/api';
import { posterUrl } from '../lib/images';
import { castInitials, formatRuntime } from '../lib/movie-details';
import { movieHref } from '../lib/routes';
import { ErrorNotice } from './Status';

interface WatchedLightboxProps {
  film: WatchedFilm;
  onClose: () => void;
  /** Client-side navigation to the movie's detail (falls back to the href). */
  onGoToMovie?: (film: WatchedFilm) => void;
  /** "Remove from watched" action. */
  onRemove?: (film: WatchedFilm) => void;
  /** The Detail screen's cast photos; the names stand in until it is ready. */
  castRow?: ReactNode;
  removing?: boolean;
  error?: unknown;
}

/**
 * The native `<dialog>` opened when a watched piece is clicked (T2/S3).
 * Shows the large poster, title, release facts, genre chips, director,
 * top-billed cast and the two actions. Escape, a backdrop click and the close
 * button all dismiss it; no marking date appears anywhere (S4).
 */
export function WatchedLightbox({
  film,
  onClose,
  onGoToMovie,
  onRemove,
  castRow = null,
  removing = false,
  error = null,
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
    film.rating === null ? null : `TMDB ${film.rating.toFixed(1)}`,
  ].filter((part): part is string => part !== null && part !== '');
  const directors =
    film.directors.length > 0 ? film.directors.join(', ') : '—';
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
          <p className="watchlb__kicker">Watched film</p>
          <h2 className="watchlb__title" id="watchlb-title">
            {film.title}
          </h2>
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
          <dl className="watchlb__facts">
            <div>
              <dt>{film.directors.length === 1 ? 'Director' : 'Directors'}</dt>
              <dd>{directors}</dd>
            </div>
            {castRow === null && (
              <div>
                <dt>Cast</dt>
                <dd>{cast}</dd>
              </div>
            )}
          </dl>
          {error !== null && <ErrorNotice error={error} />}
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
            <button
              type="button"
              className="btn"
              disabled={removing}
              onClick={() => onRemove?.(film)}
            >
              {removing ? 'Removing…' : 'Remove from watched'}
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
        {castRow !== null && <div className="watchlb__cast">{castRow}</div>}
      </div>
    </dialog>
  );
}
