import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type WatchedFilm } from '../lib/api';
import { useAsync } from '../lib/use-async';
import { useLiveVersion } from '../lib/live';
import { groupByDecade, watchedHours } from '../lib/watched-shelf';
import { movieHref } from '../lib/routes';
import { navigate } from '../lib/use-route';
import { ErrorNotice, LoadingNotice } from '../components/Status';
import { WatchedKpis } from '../components/WatchedKpis';
import { WatchedShelf } from '../components/WatchedShelf';
import { WatchedLightbox } from '../components/WatchedLightbox';

/**
 * The watched shelf (T2/S1, S3, S5): KPIs on top, movies grouped by release
 * decade, and a native lightbox with the large poster when a piece is clicked.
 * One DOM for both themes: Classic draws film frames, Videoclub cassettes.
 * No marking date is shown anywhere (S4).
 */
export function WatchedScreen() {
  const live = useLiveVersion(['item.changed', 'item.subtitles', 'item.progress']);
  const [version, setVersion] = useState(0);
  const state = useAsync(
    () => api.watchedOverview(),
    'watched:overview',
    live + version,
  );
  const [expanded, setExpanded] = useState<Set<number | null>>(
    () => new Set(),
  );
  const [selected, setSelected] = useState<WatchedFilm | null>(null);
  const [removing, setRemoving] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // Returning from the lightbox puts the focus back on the piece that opened
  // it (T2/S3). A navigation or a removal clears the trigger first.
  useEffect(() => {
    if (selected === null && triggerRef.current !== null) {
      const trigger = triggerRef.current;
      triggerRef.current = null;
      trigger.focus();
    }
  }, [selected]);

  const shelves = useMemo(
    () => (state.status === 'ready' ? groupByDecade(state.data.films) : []),
    [state],
  );

  function toggleDecade(decade: number | null): void {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(decade)) next.delete(decade);
      else next.add(decade);
      return next;
    });
  }

  function openFilm(film: WatchedFilm, trigger: HTMLButtonElement): void {
    triggerRef.current = trigger;
    setActionError(null);
    setSelected(film);
  }

  function closeLightbox(): void {
    setActionError(null);
    setSelected(null);
  }

  function goToMovie(film: WatchedFilm): void {
    triggerRef.current = null;
    setActionError(null);
    setSelected(null);
    navigate(movieHref(film.tmdbId));
  }

  function removeFilm(film: WatchedFilm): void {
    if (removing) return;
    setRemoving(true);
    setActionError(null);
    api.unmarkWatched(film.tmdbId).then(
      () => {
        setRemoving(false);
        triggerRef.current = null;
        setSelected(null);
        setVersion((current) => current + 1);
      },
      (error: unknown) => {
        setRemoving(false);
        setActionError(error);
      },
    );
  }

  return (
    <div className="page watched">
      <header className="pagehead watched__head">
        <h1 className="pagehead__title">Watched</h1>
        {state.status === 'ready' && (
          <p className="pagehead__sub">
            {state.data.total} seen · {watchedHours(state.data.minutes)} h of
            cinema · grouped by release decade.
          </p>
        )}
      </header>

      {state.status === 'loading' && <LoadingNotice />}
      {state.status === 'error' && <ErrorNotice error={state.error} />}
      {actionError !== null && selected === null && (
        <ErrorNotice error={actionError} />
      )}

      {state.status === 'ready' && (
        <>
          <WatchedKpis overview={state.data} />
          {shelves.length === 0 ? (
            <p className="empty-state">
              No watched movies with metadata yet — mark a movie as watched
              from its Detail page and its piece joins the shelf.
            </p>
          ) : (
            shelves.map((shelf) => (
              <WatchedShelf
                key={shelf.decade ?? 'unknown'}
                shelf={shelf}
                expanded={expanded.has(shelf.decade)}
                onToggle={() => toggleDecade(shelf.decade)}
                onOpenFilm={openFilm}
              />
            ))
          )}
        </>
      )}

      {selected !== null && (
        <WatchedLightbox
          film={selected}
          removing={removing}
          error={actionError}
          onClose={closeLightbox}
          onGoToMovie={goToMovie}
          onRemove={removeFilm}
        />
      )}
    </div>
  );
}
