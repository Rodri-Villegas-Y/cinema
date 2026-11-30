import { api, type LibraryItem } from '../lib/api';
import { useAsync } from '../lib/use-async';
import { LibraryCard } from '../components/LibraryCard';
import { ErrorNotice, LoadingNotice } from '../components/Status';

/**
 * Everything that was ever requested, with its independent media and
 * subtitle states. Media `ready` → the card offers Play.
 */
export function LibraryScreen() {
  const state = useAsync<LibraryItem[]>(
    () => api.libraryItems().then((library) => library.items),
    'library:items',
  );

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
              <LibraryCard key={item.id} item={item} />
            ))}
          </div>
        ))}
    </div>
  );
}
