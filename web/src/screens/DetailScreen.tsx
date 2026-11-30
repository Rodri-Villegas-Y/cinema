import { api, type Movie } from '../lib/api';
import { posterUrl } from '../lib/images';
import { navigate } from '../lib/use-route';
import { useAsync } from '../lib/use-async';
import { ErrorNotice, LoadingNotice } from '../components/Status';
import { TmdbAttribution } from '../components/TmdbAttribution';

function MovieDetail({ movie }: { movie: Movie }) {
  const poster = posterUrl(movie.posterPath);
  const genres =
    movie.genres.length > 0
      ? movie.genres.map((genre) => genre.name).join(', ')
      : '—';

  return (
    <article className="detail">
      <div className="detail__art">
        {poster ? (
          <img src={poster} alt={`${movie.title} poster`} />
        ) : (
          <span className="card__placeholder">No poster</span>
        )}
      </div>
      <div className="detail__info">
        <h1 className="detail__title">{movie.title}</h1>
        <dl className="facts">
          <div className="facts__item">
            <dt>Year</dt>
            <dd>{movie.year ?? '—'}</dd>
          </div>
          <div className="facts__item">
            <dt>Release date</dt>
            <dd>{movie.releaseDate ?? '—'}</dd>
          </div>
          <div className="facts__item">
            <dt>Rating</dt>
            <dd>{movie.voteAverage.toFixed(1)} / 10</dd>
          </div>
          <div className="facts__item">
            <dt>Original language</dt>
            <dd>{movie.originalLanguage || '—'}</dd>
          </div>
          <div className="facts__item facts__item--wide">
            <dt>Genres</dt>
            <dd>{genres}</dd>
          </div>
        </dl>
        <p className="detail__overview">
          {movie.overview || 'No overview available.'}
        </p>
        <div className="detail__actions">
          <button
            type="button"
            className="btn btn--primary btn--xl"
            disabled
            title="Downloading arrives in the next milestone"
          >
            Download
            <span className="btn__note">coming soon</span>
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => window.history.back()}
          >
            Back
          </button>
        </div>
      </div>
    </article>
  );
}

export function DetailScreen({ tmdbId }: { tmdbId: number }) {
  const state = useAsync<Movie>(() => api.movie(tmdbId), `movie:${tmdbId}`);

  return (
    <div className="page">
      <button
        type="button"
        className="btn btn--ghost detail__back"
        onClick={() => navigate('/browse')}
      >
        ‹ Browse
      </button>

      {state.status === 'loading' && <LoadingNotice />}
      {state.status === 'error' && <ErrorNotice error={state.error} />}
      {state.status === 'ready' && <MovieDetail movie={state.data} />}

      <TmdbAttribution />
    </div>
  );
}
