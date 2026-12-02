import { useState } from 'react';
import { api, type LibraryItem } from '../lib/api';
import { watchedSet } from '../lib/watched';
import { useAsync } from '../lib/use-async';
import { useLiveVersion } from '../lib/live';
import { LibraryCard } from '../components/LibraryCard';
import { RemoveDialog } from '../components/RemoveDialog';
import { ErrorNotice, LoadingNotice } from '../components/Status';

/**
 * Everything that is in the library, with its independent media and subtitle
 * states. A movie added without a download is listed too, with a Download
 * action (S6); media `ready` → Play. Removing asks what to delete (S7).
 */
export function LibraryScreen() {
  // Bumping the key reloads the list after a change (useAsync reloads on the
  // key, never on the fresh closure).
  const [version, setVersion] = useState(0);
  // Pushed changes refetch silently: no F5 needed (L53). `item.progress` is
  // pushed by the download poller, so the bar also moves without the 5 s poll
  // when the socket is up (S2).
  const live = useLiveVersion([
    'item.changed',
    'item.subtitles',
    'item.progress',
  ]);
  const state = useAsync<LibraryItem[]>(
    () => api.libraryItems().then((library) => library.items),
    `library:items:${version}`,
    live,
  );
  const [removalTarget, setRemovalTarget] = useState<LibraryItem | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);

  // S19: the eye pill on a poster is a local mark, fetched separately from
  // the library rows because it also exists for movies that are not in it.
  const watchedState = useAsync<number[]>(
    () => api.watchedIds().then((watched) => watched.tmdbIds),
    'library:watched',
    live,
  );
  const watched = watchedSet(
    watchedState.status === 'ready' ? watchedState.data : [],
  );

  const reload = () => setVersion((current) => current + 1);

  function handleDownload(item: LibraryItem): void {
    setActionError(null);
    // S6: the same request/download path as the Detail screen.
    api.requestDownload({ tmdbId: item.tmdbId }).then(reload, setActionError);
  }

  return (
    <div className="page">
      <header className="pagehead">
        <h1 className="pagehead__title">Library</h1>
        <p className="pagehead__sub">
          Movies in your library — playable as soon as the media is ready.
        </p>
      </header>

      {state.status === 'loading' && <LoadingNotice />}
      {state.status === 'error' && <ErrorNotice error={state.error} />}
      {actionError !== null && <ErrorNotice error={actionError} />}
      {state.status === 'ready' &&
        (state.data.length === 0 ? (
          <p className="empty-state">
            Your library is empty — add a movie from Browse, or open one and
            request a download.
          </p>
        ) : (
          <div className="libgrid">
            {state.data.map((item) => (
              <LibraryCard
                key={item.id}
                item={item}
                watched={watched.has(item.tmdbId)}
                onRemove={() => setRemovalTarget(item)}
                onDownload={() => handleDownload(item)}
              />
            ))}
          </div>
        ))}

      {removalTarget !== null && (
        <RemoveDialog
          item={removalTarget}
          onCancel={() => setRemovalTarget(null)}
          onRemoved={() => {
            setRemovalTarget(null);
            reload();
          }}
        />
      )}
    </div>
  );
}
