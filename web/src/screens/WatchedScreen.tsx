import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type WatchedFilm } from '../lib/api';
import { useAsync } from '../lib/use-async';
import { useLiveVersion } from '../lib/live';
import { groupByYear, watchedHours } from '../lib/watched-shelf';
import { movieHref } from '../lib/routes';
import { navigate } from '../lib/use-route';
import { ErrorNotice, LoadingNotice } from '../components/Status';
import { MainCast } from '../components/MainCast';
import { WatchedKpis } from '../components/WatchedKpis';
import { WatchedShelf } from '../components/WatchedShelf';
import { WatchedLightbox } from '../components/WatchedLightbox';

/** How far below the screen the next year is already drawn. */
const PRELOAD_MARGIN = '500px';

/**
 * The watched shelf (T2/S1, S3, S5): KPIs on top, one horizontal
 * shelf per release year, and a native lightbox with the large poster when a piece is clicked.
 * One DOM for both themes: Classic draws film frames, Videoclub cassettes.
 * The day a movie was marked is not shown or used (S4).
 */
export function WatchedScreen() {
  const live = useLiveVersion(['item.changed', 'item.subtitles', 'item.progress']);
  const [version, setVersion] = useState(0);
  const state = useAsync(
    () => api.watchedOverview(),
    'watched:overview',
    live + version,
  );
  const [selected, setSelected] = useState<WatchedFilm | null>(null);
  // The overview only carries names: photos and roles come from the same
  // details the Detail screen uses, for the open movie only (S7).
  const details = useAsync(
    () =>
      selected === null ? Promise.resolve(null) : api.movie(selected.tmdbId),
    `watched:movie:${selected?.tmdbId ?? 'none'}`,
  );
  const cast =
    details.status === 'ready' && details.data?.id === selected?.tmdbId
      ? (details.data?.cast ?? [])
      : [];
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
    () => (state.status === 'ready' ? groupByYear(state.data.films) : []),
    [state],
  );

  // S8: only the newest year is drawn at first; each time the end of the page
  // comes near, one more year is added. The effect runs again per added year,
  // so the first screen fills up by itself.
  const [years, setYears] = useState(1);
  const endRef = useRef<HTMLDivElement | null>(null);
  const hasMore = years < shelves.length;
  useEffect(() => {
    const end = endRef.current;
    if (!hasMore || end === null) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setYears((current) => current + 1);
        }
      },
      { rootMargin: PRELOAD_MARGIN },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [hasMore, years]);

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
    <div className="page">
      <header className="pagehead watched__head">
        <h1 className="pagehead__title">Watched</h1>
        {state.status === 'ready' && (
          <p className="pagehead__sub">
            {state.data.total} seen · {watchedHours(state.data.minutes)} h of
            cinema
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
            shelves.slice(0, years).map((shelf) => (
              <WatchedShelf
                key={shelf.key}
                shelf={shelf}
                onOpenFilm={openFilm}
              />
            ))
          )}
          {hasMore && <div ref={endRef} aria-hidden="true" />}
        </>
      )}

      {selected !== null && (
        <WatchedLightbox
          film={selected}
          castRow={cast.length > 0 ? <MainCast cast={cast} /> : null}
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
