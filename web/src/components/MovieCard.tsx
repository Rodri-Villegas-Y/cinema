import type { Movie } from '../lib/api';
import { posterUrl } from '../lib/images';
import { movieHref } from '../lib/routes';
import { navigate } from '../lib/use-route';

/**
 * One clickable poster. It is a real `<button>`: the TV remote only clicks,
 * so the whole card must be a single large hit target.
 */
export function MovieCard({ movie }: { movie: Movie }) {
  const poster = posterUrl(movie.posterPath);
  const year = movie.year ?? '—';

  return (
    <button
      type="button"
      className="card"
      onClick={() => navigate(movieHref(movie.id))}
      title={movie.title}
    >
      <span className="card__poster">
        {poster ? (
          <img src={poster} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="card__placeholder">No poster</span>
        )}
      </span>
      <span className="card__title">{movie.title}</span>
      <span className="card__meta">{year}</span>
    </button>
  );
}
