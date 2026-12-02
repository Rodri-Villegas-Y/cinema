import { useState } from 'react';
import {
  api,
  type Availability,
  type LibraryItem,
  type MovieDetails,
} from '../lib/api';
import { posterUrl } from '../lib/images';
import {
  canRetrySubtitles,
  findLibraryItem,
  errorLabel,
  mediaStateLabel,
  readyLibraryItem,
  subtitleStateLabel,
} from '../lib/library';
import {
  formatRuntime,
  movieDirectorHref,
  originalTitleLine,
} from '../lib/movie-details';
import { watchHref } from '../lib/routes';
import { navigate } from '../lib/use-route';
import { useAsync, type AsyncState } from '../lib/use-async';
import { useLiveVersion } from '../lib/live';
import { ActivityLog } from '../components/ActivityLog';
import { DownloadProgressBar } from '../components/DownloadProgress';
import { LibraryToggle } from '../components/LibraryToggle';
import { MainCast } from '../components/MainCast';
import { RemoveDialog } from '../components/RemoveDialog';
import { Synopsis } from '../components/Synopsis';
import { ErrorNotice, LoadingNotice } from '../components/Status';
import { TmdbAttribution } from '../components/TmdbAttribution';

type RequestState =
  | { state: 'idle' }
  | { state: 'busy' }
  | { state: 'done'; item: LibraryItem }
  | { state: 'failed'; error: unknown };

type RetryState =
  { state: 'idle' } | { state: 'busy' } | { state: 'failed'; error: unknown };

interface AvailabilityHint {
  text: string;
  tone: 'hint--ok' | 'hint--warn' | 'hint--muted';
}

/** The "Available" / "Not found" hint from the on-demand indexer check. */
function availabilityHint(state: AsyncState<Availability>): AvailabilityHint {
  if (state.status === 'loading') {
    return { text: 'Checking availability…', tone: 'hint--muted' };
  }
  if (state.status === 'error') {
    return { text: 'Availability check failed', tone: 'hint--warn' };
  }
  const { available, candidates } = state.data;
  if (!available) return { text: 'Not found', tone: 'hint--warn' };
  return {
    text:
      candidates.length === 1
        ? 'Available · 1 release'
        : `Available · ${candidates.length} releases`,
    tone: 'hint--ok',
  };
}

interface MovieDetailProps {
  movie: MovieDetails;
  /** The library entry for this movie, whatever its state. */
  tracked: LibraryItem | null;
  /** The same entry only when it can be watched now. */
  playable: LibraryItem | null;
  availability: AsyncState<Availability>;
  request: RequestState;
  retry: RetryState;
  /** "Search subtitles again" is offered only for none/failed subtitles. */
  retryable: boolean;
  /** S6: the movie is in the library (either shape of the toggle). */
  inLibrary: boolean;
  adding: boolean;
  onDownload: () => void;
  onRetrySubtitles: () => void;
  onToggleLibrary: () => void;
  onOpenLibrary: () => void;
}

function MovieDetail({
  movie,
  tracked,
  playable,
  availability,
  request,
  retry,
  retryable,
  inLibrary,
  adding,
  onDownload,
  onRetrySubtitles,
  onToggleLibrary,
  onOpenLibrary,
}: MovieDetailProps) {
  const poster = posterUrl(movie.posterPath);
  const genres =
    movie.genres.length > 0
      ? movie.genres.map((genre) => genre.name).join(', ')
      : '—';
  // S10: only a genuinely different original title gets its own line.
  const originalTitle = originalTitleLine(movie.title, movie.originalTitle);
  // S11: `null` when TMDB has no runtime, so the fact is simply not there.
  const runtime = formatRuntime(movie.runtime);
  const directors = movie.directors ?? [];
  const hint = availabilityHint(availability);
  const busy = request.state === 'busy';
  const retrying = retry.state === 'busy';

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
        {originalTitle && <p className="detail__original">{originalTitle}</p>}
        <dl className="facts">
          <div className="facts__item">
            <dt>Year</dt>
            <dd>{movie.year ?? '—'}</dd>
          </div>
          {runtime && (
            <div className="facts__item">
              <dt>Runtime</dt>
              <dd>{runtime}</dd>
            </div>
          )}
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
        {directors.length > 0 && (
          <p className="detail__credit">
            {directors.length > 1 ? 'Directors' : 'Director'}:{' '}
            {directors.map((person, index) => (
              <span key={person.id}>
                {index > 0 && ', '}
                <button
                  type="button"
                  className="linkbtn"
                  onClick={() => navigate(movieDirectorHref(person))}
                >
                  {person.name}
                </button>
              </span>
            ))}
          </p>
        )}
        <Synopsis text={movie.overview || 'No overview available.'} />

        <p className={`hint ${hint.tone}`} role="status">
          {hint.text}
        </p>
        {tracked && (
          <div className="detail__tracked" role="status">
            <p className="hint hint--muted">
              In library — {mediaStateLabel(tracked.mediaState)}
              {tracked.error ? ` — ${errorLabel(tracked.error)}` : ''} ·{' '}
              {subtitleStateLabel(tracked.subtitleState)}
            </p>
            {tracked.progress && (
              <DownloadProgressBar progress={tracked.progress} />
            )}
          </div>
        )}

        <div className="detail__actions">
          {playable && (
            <button
              type="button"
              className="btn btn--primary btn--xl"
              onClick={() => navigate(watchHref(playable.id))}
            >
              ▶ Play
            </button>
          )}
          <LibraryToggle
            variant="button"
            inLibrary={inLibrary}
            title={movie.title}
            onToggle={onToggleLibrary}
            busy={adding}
          />
          <button
            type="button"
            className={`btn btn--xl ${playable ? 'btn--ghost' : 'btn--primary'}`}
            disabled={busy}
            onClick={onDownload}
            title="Search indexers and start the download"
          >
            {busy ? 'Requesting…' : playable ? 'Download again' : 'Download'}
          </button>
          {retryable && (
            <button
              type="button"
              className="btn btn--ghost btn--xl"
              disabled={retrying}
              onClick={onRetrySubtitles}
              title="Search OpenSubtitles again for these subtitles"
            >
              {retrying ? 'Searching…' : 'Search subtitles again'}
            </button>
          )}
        </div>

        {request.state === 'done' && (
          <div className="detail__request" role="status">
            <p className="hint hint--muted">
              Added to the library — {mediaStateLabel(request.item.mediaState)}.
              Progress shows up in the Library.
            </p>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={onOpenLibrary}
            >
              Open Library
            </button>
          </div>
        )}
        {request.state === 'failed' && <ErrorNotice error={request.error} />}
        {retry.state === 'failed' && <ErrorNotice error={retry.error} />}
      </div>
    </article>
  );
}

export function DetailScreen({ tmdbId }: { tmdbId: number }) {
  const movieState = useAsync<MovieDetails>(
    () => api.movie(tmdbId),
    `movie:${tmdbId}`,
  );
  const availabilityState = useAsync<Availability>(
    () => api.availability(tmdbId),
    `availability:${tmdbId}`,
  );
  // Bumping the version re-runs the library request, which is how the screen
  // picks up the subtitle state the retry just changed.
  const [libraryVersion, setLibraryVersion] = useState(0);
  const live = useLiveVersion([
    'item.changed',
    'item.subtitles',
    'item.progress',
  ]);
  const libraryState = useAsync<LibraryItem[]>(
    () => api.libraryItems().then((library) => library.items),
    `library:items:${libraryVersion}`,
    live,
  );
  const [request, setRequest] = useState<RequestState>({ state: 'idle' });
  const [retry, setRetry] = useState<RetryState>({ state: 'idle' });
  const [removalTarget, setRemovalTarget] = useState<LibraryItem | null>(null);
  const [adding, setAdding] = useState(false);
  const [libraryError, setLibraryError] = useState<unknown>(null);

  const download = () => {
    if (request.state === 'busy') return;
    setRequest({ state: 'busy' });
    // The default quality profile comes from the backend config.
    api.requestDownload({ tmdbId }).then(
      ({ item }) => setRequest({ state: 'done', item }),
      (error: unknown) => setRequest({ state: 'failed', error }),
    );
  };

  const libraryItems = libraryState.status === 'ready' ? libraryState.data : [];
  const tracked = findLibraryItem(libraryItems, tmdbId);
  const playable = readyLibraryItem(libraryItems, tmdbId);

  const retrySubtitles = () => {
    if (!tracked || retry.state === 'busy') return;
    setRetry({ state: 'busy' });
    api.retrySubtitles(tracked.id).then(
      () => {
        setRetry({ state: 'idle' });
        setLibraryVersion((version) => version + 1);
      },
      (error: unknown) => setRetry({ state: 'failed', error }),
    );
  };

  /**
   * S6: add the movie to the library without downloading it. When it is
   * already there, the same toggle asks what to delete (S7).
   */
  const toggleLibrary = () => {
    if (tracked) {
      setRemovalTarget(tracked);
      return;
    }
    if (adding) return;
    setAdding(true);
    setLibraryError(null);
    api.addToLibrary(tmdbId).then(
      () => {
        setAdding(false);
        setLibraryVersion((version) => version + 1);
      },
      (error: unknown) => {
        setAdding(false);
        setLibraryError(error);
      },
    );
  };

  return (
    <div className="page">
      {movieState.status === 'loading' && <LoadingNotice />}
      {movieState.status === 'error' && (
        <ErrorNotice error={movieState.error} />
      )}
      {movieState.status === 'ready' && (
        <>
          <MovieDetail
            movie={movieState.data}
            tracked={tracked}
            playable={playable}
            availability={availabilityState}
            request={request}
            retry={retry}
            retryable={canRetrySubtitles(tracked)}
            inLibrary={tracked !== null}
            adding={adding}
            onDownload={download}
            onRetrySubtitles={retrySubtitles}
            onToggleLibrary={toggleLibrary}
            onOpenLibrary={() => navigate('/library')}
          />
          <MainCast cast={movieState.data.cast} />
        </>
      )}

      {libraryError !== null && <ErrorNotice error={libraryError} />}

      {tracked && (
        // T17: the per-item activity log, only once the movie is tracked.
        <ActivityLog item={tracked} />
      )}

      {removalTarget !== null && (
        <RemoveDialog
          item={removalTarget}
          onCancel={() => setRemovalTarget(null)}
          onRemoved={() => {
            setRemovalTarget(null);
            setLibraryVersion((version) => version + 1);
          }}
        />
      )}

      <TmdbAttribution />
    </div>
  );
}
