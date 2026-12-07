import { useEffect, useState } from 'react';
import {
  api,
  type Availability,
  type LibraryItem,
  type MovieDetails,
  type UserList,
} from '../lib/api';
import { posterUrl } from '../lib/images';
import {
  canRetrySubtitles,
  findLibraryItem,
  errorLabel,
  mediaBadge,
  readyLibraryItem,
  subtitleBadge,
  upgradeLabel,
} from '../lib/library';
import {
  formatRuntime,
  movieDirectorHref,
  originalTitleLine,
  trailerEmbedUrl,
} from '../lib/movie-details';
import { isWatched } from '../lib/watched';
import { watchHref } from '../lib/routes';
import { goBack, navigate } from '../lib/use-route';
import { useAsync, type AsyncState } from '../lib/use-async';
import { useLiveVersion } from '../lib/live';
import { ActivityLog } from '../components/ActivityLog';
import { DownloadProgressBar } from '../components/DownloadProgress';
import { LibraryToggle } from '../components/LibraryToggle';
import { ListsMenu } from '../components/ListsMenu';
import { MainCast } from '../components/MainCast';
import { StatePill } from '../components/StatePill';
import { RemoveDialog } from '../components/RemoveDialog';
import { ReleasePicker } from '../components/ReleasePicker';
import { Synopsis } from '../components/Synopsis';
import { TrailerDialog } from '../components/TrailerDialog';
import { WatchedPill } from '../components/WatchedPill';
import { WatchedToggle } from '../components/WatchedToggle';
import { ErrorNotice, LoadingNotice } from '../components/Status';
import { TmdbAttribution } from '../components/TmdbAttribution';

type RequestState =
  | { state: 'idle' }
  | { state: 'busy' }
  | { state: 'done'; item: LibraryItem }
  | { state: 'failed'; error: unknown };

type RetryState =
  { state: 'idle' } | { state: 'busy' } | { state: 'failed'; error: unknown };

/** S8: what the last "look for a better version" click answered. */
type UpgradeState =
  | { state: 'idle' }
  | { state: 'busy' }
  | { state: 'none' }
  | { state: 'failed'; error: unknown };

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
  upgrade: UpgradeState;
  /** "Search subtitles again" is offered only for none/failed subtitles. */
  retryable: boolean;
  /** S6: the movie is in the library (either shape of the toggle). */
  inLibrary: boolean;
  adding: boolean;
  /** S19: the movie is marked watched. */
  watched: boolean;
  /** The watched mark is being written. */
  watching: boolean;
  onDownload: () => void;
  onAdvancedDownload: () => void;
  onUpgrade: () => void;
  /** T2: open the picker that replaces the file of a playable movie. */
  onChooseVersion: () => void;
  onRetrySubtitles: () => void;
  onToggleLibrary: () => void;
  onToggleWatched: () => void;
  /** S3: the user's lists, for the membership dropdown. */
  lists: UserList[];
  /** S3: the lists this movie belongs to right now. */
  memberListIds: number[];
  /** A membership write is in flight. */
  listsBusy: boolean;
  onToggleList: (list: UserList, member: boolean) => void;
}

function MovieDetail({
  movie,
  tracked,
  playable,
  availability,
  request,
  retry,
  upgrade,
  retryable,
  inLibrary,
  adding,
  watched,
  watching,
  onDownload,
  onAdvancedDownload,
  onUpgrade,
  onChooseVersion,
  onRetrySubtitles,
  onToggleLibrary,
  onToggleWatched,
  lists,
  memberListIds,
  listsBusy,
  onToggleList,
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
  // S20: the trailer opens in a modal; no key, no button.
  const [trailerOpen, setTrailerOpen] = useState(false);
  const trailerUrl = trailerEmbedUrl(movie.trailerKey);
  const hint = availabilityHint(availability);
  const busy = request.state === 'busy';
  const retrying = retry.state === 'busy';
  // S8: a better version runs next to the playable file, never instead of it.
  const upgrading = upgradeLabel(tracked?.upgrade);
  const upgradeBusy = upgrade.state === 'busy' || Boolean(tracked?.upgrade);

  return (
    <article className="detail">
      <div className="detail__art">
        {poster ? (
          <img src={poster} alt={`${movie.title} poster`} />
        ) : (
          <span className="card__placeholder">No poster</span>
        )}
        {watched && <WatchedPill className="detail__watched" />}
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
          {tracked?.selectedQuality && (
            <div className="facts__item">
              <dt>Quality</dt>
              <dd>{tracked.selectedQuality}</dd>
            </div>
          )}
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
            <div className="badges">
              <StatePill badge={mediaBadge(tracked.mediaState)} />
              <StatePill badge={subtitleBadge(tracked.subtitleState)} />
            </div>
            {tracked.error && (
              <p className="hint hint--muted">{errorLabel(tracked.error)}</p>
            )}
            {tracked.progress && (
              <DownloadProgressBar progress={tracked.progress} />
            )}
            {upgrading && (
              <>
                <p className="hint hint--muted">{upgrading}</p>
                {tracked.upgrade?.progress && (
                  <DownloadProgressBar progress={tracked.upgrade.progress} />
                )}
              </>
            )}
          </div>
        )}
        {upgrade.state === 'none' && (
          <p className="hint hint--muted" role="status">
            No better version found — the file you have is the best release the
            indexers know right now.
          </p>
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
          <WatchedToggle
            watched={watched}
            title={movie.title}
            onToggle={onToggleWatched}
            busy={watching}
          />
          {tracked && lists.length > 0 && (
            // S3: only a tracked movie can sit in a list, and only when the
            // user has created at least one (Settings owns creating them).
            <ListsMenu
              lists={lists}
              memberIds={memberListIds}
              busy={listsBusy}
              onToggle={onToggleList}
            />
          )}
          {trailerUrl && (
            <button
              type="button"
              className="btn btn--ghost btn--xl"
              onClick={() => setTrailerOpen(true)}
            >
              ▶ Trailer
            </button>
          )}
          {playable ? (
            // S8: "Download again" is gone. On a playable movie the useful
            // action is finding a strictly better release and swapping the
            // file, keeping what the user already watched working meanwhile.
            // S1 (T2): the second action is the user's own choice — any
            // release, a lower resolution included, replaces the file.
            <>
              <button
                type="button"
                className="btn btn--ghost btn--xl"
                disabled={upgradeBusy}
                onClick={onUpgrade}
                title="Search indexers for a better release of this movie"
              >
                {upgrading ? upgrading : 'Look for a better version'}
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                disabled={upgradeBusy}
                onClick={onChooseVersion}
                title="Pick another release and replace the current file with it (subtitles are kept)"
              >
                Choose another version
              </button>
            </>
          ) : (
            // S1: the same download, but the user chooses the release. It is
            // the answer to "the automatic 1080p has no original audio".
            <>
              <button
                type="button"
                className="btn btn--xl btn--primary"
                disabled={busy}
                onClick={onDownload}
                title="Search indexers and start the download"
              >
                {busy ? 'Requesting…' : 'Download'}
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                disabled={busy}
                onClick={onAdvancedDownload}
                title="See the releases the indexers found and pick the one to download"
              >
                Advanced download
              </button>
            </>
          )}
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
          <button type="button" className="btn btn--ghost" onClick={goBack}>
            ‹ Back
          </button>
        </div>

        {request.state === 'failed' && <ErrorNotice error={request.error} />}
        {retry.state === 'failed' && <ErrorNotice error={retry.error} />}
        {upgrade.state === 'failed' && <ErrorNotice error={upgrade.error} />}
      </div>

      {trailerOpen && trailerUrl && (
        <TrailerDialog
          title={movie.title}
          embedUrl={trailerUrl}
          onClose={() => setTrailerOpen(false)}
        />
      )}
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
  const [upgrade, setUpgrade] = useState<UpgradeState>({ state: 'idle' });
  const [removalTarget, setRemovalTarget] = useState<LibraryItem | null>(null);
  // S1: the advanced-download picker is open.
  const [pickingRelease, setPickingRelease] = useState(false);
  // S1 (T2): the same picker, replacing the file of a playable movie.
  const [pickingVersion, setPickingVersion] = useState(false);
  const [adding, setAdding] = useState(false);
  const [libraryError, setLibraryError] = useState<unknown>(null);
  // S19: the watched mark is its own list (it also exists for movies that are
  // not in the library), so it has its own refresh counter.
  const [watchedVersion, setWatchedVersion] = useState(0);
  const [watching, setWatching] = useState(false);
  const watchedState = useAsync<number[]>(
    () => api.watchedIds().then((ids) => ids.tmdbIds),
    `library:watched:${watchedVersion}`,
    live,
  );
  const watchedIds = watchedState.status === 'ready' ? watchedState.data : [];
  const watched = isWatched(watchedIds, tmdbId);

  // S3: the user's lists, read once per visit (Settings edits them rarely).
  const listsState = useAsync<UserList[]>(
    () => api.lists().then((all) => all.lists),
    'lists:all',
  );
  const userLists = listsState.status === 'ready' ? listsState.data : [];

  // S3: optimistic membership. The overlay replaces the stored ids while a
  // write is in flight or until the library is read again, so a failed write
  // reverts to what the screen showed.
  const [memberOverride, setMemberOverride] = useState<number[] | null>(null);
  const [listsBusy, setListsBusy] = useState(false);

  useEffect(() => {
    // A fresh library read (this movie or another one) is the truth again.
    setMemberOverride(null);
  }, [tmdbId, libraryVersion]);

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
  const memberListIds = memberOverride ?? tracked?.listIds ?? [];

  /**
   * S8: search for a strictly better release. The current file keeps playing
   * while it downloads; `no_better_release` is a normal answer, not an error.
   */
  const requestUpgrade = () => {
    if (!tracked || upgrade.state === 'busy') return;
    setUpgrade({ state: 'busy' });
    api.upgradeItem(tracked.id).then(
      (answer) => {
        setUpgrade(answer.upgraded ? { state: 'idle' } : { state: 'none' });
        setLibraryVersion((version) => version + 1);
      },
      (error: unknown) => setUpgrade({ state: 'failed', error }),
    );
  };

  /** S19: toggle the local watched mark. */
  const toggleWatched = () => {
    if (watching) return;
    setWatching(true);
    const write = watched ? api.unmarkWatched(tmdbId) : api.markWatched(tmdbId);
    write.then(
      () => {
        setWatching(false);
        setWatchedVersion((version) => version + 1);
      },
      (error: unknown) => {
        setWatching(false);
        setLibraryError(error);
      },
    );
  };

  /**
   * S3: put the movie in one or several lists. Optimistic: the panel shows
   * the intended state immediately; a failed write reverts it.
   */
  const toggleList = (list: UserList, member: boolean) => {
    const item = tracked;
    if (!item || listsBusy) return;
    const previous = memberOverride ?? item.listIds;
    const next = member
      ? [...previous, list.id].sort((a, b) => a - b)
      : previous.filter((id) => id !== list.id);
    setMemberOverride(next);
    setListsBusy(true);
    setLibraryError(null);
    const write = member
      ? api.addToList(list.id, item.id)
      : api.removeFromList(list.id, item.id);
    write.then(
      () => setListsBusy(false),
      (error: unknown) => {
        setMemberOverride(previous);
        setListsBusy(false);
        setLibraryError(error);
      },
    );
  };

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
            upgrade={upgrade}
            retryable={canRetrySubtitles(tracked)}
            inLibrary={tracked !== null}
            adding={adding}
            watched={watched}
            watching={watching}
            onDownload={download}
            onAdvancedDownload={() => setPickingRelease(true)}
            onUpgrade={requestUpgrade}
            onChooseVersion={() => setPickingVersion(true)}
            onRetrySubtitles={retrySubtitles}
            onToggleLibrary={toggleLibrary}
            onToggleWatched={toggleWatched}
            lists={userLists}
            memberListIds={memberListIds}
            listsBusy={listsBusy}
            onToggleList={toggleList}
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

      {pickingRelease && movieState.status === 'ready' && (
        // S1: the user picks the release; the same state the normal Download
        // shows is set once the backend started it.
        <ReleasePicker
          tmdbId={tmdbId}
          title={movieState.data.title}
          onCancel={() => setPickingRelease(false)}
          onStarted={(item) => {
            setPickingRelease(false);
            setRequest({ state: 'done', item });
          }}
        />
      )}

      {pickingVersion && playable && movieState.status === 'ready' && (
        // S1 (T2): replace the file with the release the user picks. The
        // item's own `upgrade` state then drives the same progress label and
        // bar the better-version flow shows.
        <ReleasePicker
          tmdbId={tmdbId}
          title={movieState.data.title}
          replaceItemId={playable.id}
          onCancel={() => setPickingVersion(false)}
          onStarted={() => {
            setPickingVersion(false);
            setUpgrade({ state: 'idle' });
            setLibraryVersion((version) => version + 1);
          }}
        />
      )}

      <TmdbAttribution />
    </div>
  );
}
