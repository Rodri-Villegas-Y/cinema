import { useState } from 'react';
import { api, type LibraryItem } from '../lib/api';
import { useAsync } from '../lib/use-async';
import { useLiveVersion } from '../lib/live';
import { LibraryCard } from '../components/LibraryCard';
import { ErrorNotice, LoadingNotice } from '../components/Status';

/**
 * Everything that was ever requested, with its independent media and
 * subtitle states. Media `ready` → the card offers Play. Each card also
 * offers a two-step Delete (T15).
 */
export function LibraryScreen() {
  // Bumping the key reloads the list after a delete (useAsync reloads on the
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

  function handleDelete(itemId: number): void {
    api
      .deleteItem(itemId)
      .then(() => setVersion((current) => current + 1))
      .catch(() => {
        // A failed delete (e.g. the media is gone already) is surfaced by
        // the next reload; nothing to do here.
      });
  }

  return (
    <div className="page">
      <header className="pagehead">
        <h1 className="pagehead__title">Library</h1>
        <p className="pagehead__sub">
          Requested movies — playable as soon as the media is ready.
        </p>
      </header>

      {state.status === 'loading' && <LoadingNotice />}
      {state.status === 'error' && <ErrorNotice error={state.error} />}
      {state.status === 'ready' &&
        (state.data.length === 0 ? (
          <p className="empty-state">
            Your library is empty — open a movie and request a download.
          </p>
        ) : (
          <div className="libgrid">
            {state.data.map((item) => (
              <LibraryCard
                key={item.id}
                item={item}
                onDelete={() => handleDelete(item.id)}
              />
            ))}
          </div>
        ))}
    </div>
  );
}
