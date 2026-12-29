import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type LibraryItem, type UserList } from '../lib/api';
import { watchedSet } from '../lib/watched';
import { itemsOfList, unlistedItems } from '../lib/library';
import { useAsync } from '../lib/use-async';
import { useLiveVersion } from '../lib/live';
import { libraryHref } from '../lib/routes';
import { navigate, useRoute } from '../lib/use-route';
import {
  VHS_INTERFERENCE_MS,
  checkVhsListName,
  vhsDropAdds,
  vhsListSwitch,
  vhsShelfGlitch,
  type VhsDragPayload,
} from '../lib/vhs';
import { LibraryCard } from '../components/LibraryCard';
import { VhsShelf } from '../components/VhsShelf';
import { VhsCollection } from '../components/VhsCollection';
import { VhsMovieGrid } from '../components/VhsMovieGrid';
import { ErrorNotice, LoadingNotice } from '../components/Status';
import '../vhs.css';

/**
 * Everything that is in the library, with its independent media and subtitle
 * states. The user's lists sit on a VHS shelf above the movies (L7): a click
 * on a cassette opens its collection (an internal filter of the same grid,
 * L3) and a second click closes it, bringing back the unlisted movies (S5).
 * Without lists the grid is exactly the pre-feature library (S2).
 */
function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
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
  // Spoken feedback for actions that leave no visible mark of their own.
  const [notice, setNotice] = useState<string | null>(null);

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

  // Keep the last successful shelf while refreshing. Retrying a failed read
  // must never replay a successful creation or reset the open collection.
  const [userLists, setUserLists] = useState<UserList[]>([]);
  const [listsVersion, setListsVersion] = useState(0);
  const [listsFailed, setListsFailed] = useState(false);
  const refreshLists = () => setListsVersion((current) => current + 1);
  useEffect(() => {
    let active = true;
    setListsFailed(false);
    api.lists().then(
      ({ lists }) => {
        if (active) setUserLists(lists);
      },
      () => {
        if (active) setListsFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [listsVersion]);

  // S7 (L3): the open list is an internal filter of the same grid, not a
  // separate page; `null` is the unfiltered Library.
  // L12: kept in the URL (`?list=`), so a detail's Back returns to the list.
  const route = useRoute();
  const openListId =
    route.name === 'library' && route.listId !== undefined
      ? route.listId
      : null;
  const setOpenListId = (listId: number | null) =>
    navigate(libraryHref(listId), { replace: true });
  const openList = userLists.find((list) => list.id === openListId) ?? null;

  // L7: "New list" in the heading creates a list with the existing API (S1).
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // L9: only a real A→B switch runs the 300 ms scanlines over the shelf,
  // started synchronously on the click (never in an effect, so selecting a
  // list causes no extra render or card remount). First open, close, return
  // from a movie and refresh keep the run at 0; a new run id restarts the
  // overlay for rapid switches.
  const [shelfGlitchRun, setShelfGlitchRun] = useState(0);
  const glitchTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (glitchTimer.current !== null) {
        window.clearTimeout(glitchTimer.current);
      }
    },
    [],
  );

  const reload = () => setVersion((current) => current + 1);

  function clearGlitchTimer(): void {
    if (glitchTimer.current !== null) {
      window.clearTimeout(glitchTimer.current);
      glitchTimer.current = null;
    }
  }

  function handleDownload(item: LibraryItem): void {
    setActionError(null);
    // S6: the same request/download path as the Detail screen.
    api.requestDownload({ tmdbId: item.tmdbId }).then(reload, setActionError);
  }

  /** L7: a second click on the open cassette closes its collection (S7). */
  function handleSelectList(list: UserList): void {
    if (openList?.id === list.id) return handleCloseCollection();
    setNotice(null);
    const currentListId = openList?.id ?? null;
    const nextListId = list.id;
    const switched = vhsListSwitch(currentListId, nextListId);
    setOpenListId(nextListId);
    clearGlitchTimer();
    if (!switched || prefersReducedMotion()) {
      setShelfGlitchRun(0);
      return;
    }
    setShelfGlitchRun((run) => vhsShelfGlitch(run, currentListId, nextListId));
    glitchTimer.current = window.setTimeout(() => {
      glitchTimer.current = null;
      setShelfGlitchRun(0);
    }, VHS_INTERFERENCE_MS);
  }

  /** L9: closing a collection never plays the scanlines. */
  function handleCloseCollection(): void {
    setNotice(null);
    clearGlitchTimer();
    setShelfGlitchRun(0);
    setOpenListId(null);
  }

  /** L7: dropping a movie on a cassette adds it to that list (S3 contract). */
  function handleDropMovie(list: UserList, payload: VhsDragPayload): void {
    if (state.status !== 'ready') return;
    const item =
      state.data.find((entry) => entry.id === payload.itemId) ??
      state.data.find((entry) => entry.tmdbId === payload.tmdbId);
    if (!item || !vhsDropAdds(item, list.id)) return;
    setActionError(null);
    setNotice(null);
    api.addToList(list.id, item.id).then(
      () => {
        setNotice(`Added ${item.title} to ${list.name}.`);
        reload();
      },
      (error: unknown) => setActionError(error),
    );
  }

  function handleCreateList(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const check = checkVhsListName(newName);
    if (!check.ok) {
      setNameError(check.message);
      return;
    }
    setActionError(null);
    setNameError(null);
    setBusy(true);
    api.createList(check.name).then(
      (created) => {
        setBusy(false);
        setCreating(false);
        setNewName('');
        setNotice(`Created the list ${created.list.name}.`);
        setUserLists((lists) =>
          lists.some((list) => list.id === created.list.id)
            ? lists
            : [...lists, created.list],
        );
        refreshLists();
      },
      (error: unknown) => {
        setBusy(false);
        setActionError(error);
      },
    );
  }

  return (
    <div className="page">
      <header className="pagehead pagehead--library">
        <h1 className="pagehead__title">Library</h1>
        <div className="vhs-newlist">
          {creating ? (
            <form className="vhs-newlist__form" onSubmit={handleCreateList}>
              <label className="vhs-newlist__field">
                <span className="field__label">New list name</span>
                <input
                  className="field__input"
                  value={newName}
                  onChange={(event) => {
                    setNewName(event.target.value);
                    setNameError(null);
                  }}
                  placeholder="e.g. Koreanas"
                  aria-label="New list name"
                  autoFocus
                />
              </label>
              <button
                type="submit"
                className="btn btn--primary"
                disabled={busy}
              >
                Create list
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                disabled={busy}
                onClick={() => {
                  setCreating(false);
                  setNewName('');
                  setNameError(null);
                }}
              >
                Cancel
              </button>
              {nameError && (
                <p className="vhs-newlist__error" role="alert">
                  {nameError}
                </p>
              )}
            </form>
          ) : (
            <button
              type="button"
              className="btn btn--ghost vhs-newlist__open"
              onClick={() => setCreating(true)}
            >
              + New list
            </button>
          )}
        </div>
      </header>

      {state.status === 'loading' && <LoadingNotice />}
      {state.status === 'error' && <ErrorNotice error={state.error} />}
      {actionError !== null && <ErrorNotice error={actionError} />}
      {listsFailed && (
        <div className="notice notice--error" role="alert">
          Could not load lists.{' '}
          <button
            type="button"
            className="btn btn--ghost"
            onClick={refreshLists}
          >
            Retry lists
          </button>
        </div>
      )}
      {notice !== null && (
        <p className="vhs-notice" role="status">
          {notice}
        </p>
      )}
      {state.status === 'ready' &&
        (state.data.length === 0 && userLists.length === 0 ? (
          <p className="empty-state">
            Your library is empty — add a movie from Browse, or open one and
            request a download.
          </p>
        ) : userLists.length === 0 ? (
          // S2: no lists → the library grid exactly as it was before the
          // lists feature; the shelf only appears once a list exists.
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
            <VhsShelf
              lists={userLists}
              items={state.data}
              activeListId={openList ? openList.id : null}
              glitchRun={shelfGlitchRun}
              onSelect={handleSelectList}
              onDropMovie={handleDropMovie}
            />
            {openList ? (
              // S7: the collection of that list, rendered with the same
              // library cards; its close button (or a second click on the
              // cassette) brings back the unlisted movies (L7). L9: no list
              // `key`, so the shared cards keep their identity and the grid
              // is never remounted or animated on a list switch.
              <VhsCollection
                list={openList}
                items={itemsOfList(state.data, openList.id)}
                watched={watched}
                onClose={handleCloseCollection}
                onDownload={handleDownload}
              />
            ) : (
              // S5/S6: movies in no list, after the shelf; hidden when every
              // movie is in a list. They are the drag sources for the VHS.
              unlistedItems(state.data).length > 0 && (
                <>
                  <h2 className="field__label library__sectionlabel">
                    Movies without a list
                  </h2>
                  <VhsMovieGrid
                    items={unlistedItems(state.data)}
                    watched={watched}
                    onDownload={handleDownload}
                  />
                </>
              )
            )}
          </>
        ))}
    </div>
  );
}
