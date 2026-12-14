import { useState } from 'react';
import { api, type LibraryItem, type UserList } from '../lib/api';
import { watchedSet } from '../lib/watched';
import { itemsOfList, unlistedItems } from '../lib/library';
import { useAsync } from '../lib/use-async';
import { useLiveVersion } from '../lib/live';
import { libraryHref } from '../lib/routes';
import { navigate, useRoute } from '../lib/use-route';
import { LibraryCard } from '../components/LibraryCard';
import { ErrorNotice, LoadingNotice } from '../components/Status';

/**
 * Everything that is in the library, with its independent media and subtitle
 * states. A movie added without a download is listed too, with a Download
 * action (S6); media `ready` → Play. Removal lives on the Detail screen (S7).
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

  // S1: the user's lists, read on mount — Settings owns editing them.
  const listsState = useAsync<UserList[]>(
    () => api.lists().then((all) => all.lists),
    'library:lists',
  );
  const userLists = listsState.status === 'ready' ? listsState.data : [];
  // S7 (L3): the open list is an internal filter of the same grid, not a
  // separate page; `null` is the unfiltered Library.
  // L12: kept in the URL (`?list=`), so a detail's Back returns to the list.
  const route = useRoute();
  const openListId =
    route.name === 'library' && route.listId !== undefined ? route.listId : null;
  const setOpenListId = (listId: number | null) =>
    navigate(libraryHref(listId), { replace: true });
  const openList = userLists.find((list) => list.id === openListId) ?? null;

  const reload = () => setVersion((current) => current + 1);

  function handleDownload(item: LibraryItem): void {
    setActionError(null);
    // S6: the same request/download path as the Detail screen.
    api.requestDownload({ tmdbId: item.tmdbId }).then(reload, setActionError);
  }

  return (
    <div className="page">
      <header className="pagehead">
        <h1 className="pagehead__title">
          {openList ? `Library: ${openList.name}` : 'Library'}
        </h1>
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
        ) : openList ? (
          // S7: the movies of that list, rendered exactly like the library
          // grid above (a filter, L3). The way back is one tap next to it.
          <>
            <div className="library__listbar">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setOpenListId(null)}
              >
                ‹ All lists
              </button>
            </div>
            {itemsOfList(state.data, openList.id).length === 0 ? (
              <p className="empty-state">
                No movies in this list yet — open a movie and use “Add to
                list”.
              </p>
            ) : (
              <div className="libgrid">
                {itemsOfList(state.data, openList.id).map((item) => (
                  <LibraryCard
                    key={item.id}
                    item={item}
                    watched={watched.has(item.tmdbId)}
                    onDownload={() => handleDownload(item)}
                  />
                ))}
              </div>
            )}
          </>
        ) : userLists.length === 0 ? (
          // S2: no lists → the library exactly as it was before the feature.
          <div className="libgrid">
            {state.data.map((item) => (
              <LibraryCard
                key={item.id}
                item={item}
                watched={watched.has(item.tmdbId)}
                onDownload={() => handleDownload(item)}
              />
            ))}
          </div>
        ) : (
          <>
            {/* L6: same label style as "Movies without a list", and only on
                the overview (inside a list it would be redundant). */}
            <h2 className="field__label library__sectionlabel library__sectionlabel--first">
              Categorized Movies
            </h2>
            {/* S4: one card per list, as wide as a movie card (L6). */}
            <div className="libgrid listgrid">
              {userLists.map((list) => (
                <button
                  key={list.id}
                  type="button"
                  className="listcard"
                  aria-label={`Open the list ${list.name}`}
                  onClick={() => setOpenListId(list.id)}
                >
                  <span className="listcard__name">{list.name}</span>
                </button>
              ))}
            </div>
            {/* S5: movies in no list, after the cards. S6: hidden when every
                movie is in a list. */}
            {unlistedItems(state.data).length > 0 && (
              <>
                <h2 className="field__label library__sectionlabel">
                  Movies without a list
                </h2>
                <div className="libgrid">
                  {unlistedItems(state.data).map((item) => (
                    <LibraryCard
                      key={item.id}
                      item={item}
                      watched={watched.has(item.tmdbId)}
                      onDownload={() => handleDownload(item)}
                    />
                  ))}
                </div>
              </>
            )}
          </>
        ))}
    </div>
  );
}
