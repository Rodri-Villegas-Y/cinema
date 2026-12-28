import { useCallback, useEffect, useRef, useState } from 'react';
import type { Movie } from '../lib/api';
import { planEdgeScroll, stepFor } from '../lib/edge-scroll';
import { MovieCard } from './MovieCard';

interface CinemaRowProps {
  title: string;
  movies: Movie[];
  emptyLabel?: string;
}

/**
 * Horizontal, **pointer-first** row.
 *
 * The TV remote moves a cursor and, at a screen edge, the browser emits
 * `wheel` events; there are no arrow-key events at all. So the row listens on
 * `window` (the wheel may be dispatched at the edge, not over the element),
 * hit-tests itself with the pointer position, and scrolls when the pointer is
 * in the left/right edge zone. Mid-screen and top/bottom wheels are left
 * alone so the page still scrolls vertically.
 *
 * The on-screen chevrons are the pointer-only fallback: they scroll with a
 * plain click, so a row is usable even if a browser never fires edge wheels.
 */
export function CinemaRow({ title, movies, emptyLabel }: CinemaRowProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [arrows, setArrows] = useState({ back: false, forward: false });

  const syncArrows = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const maxScroll = track.scrollWidth - track.clientWidth;
    setArrows({
      back: track.scrollLeft > 4,
      forward: track.scrollLeft < maxScroll - 4,
    });
  }, []);

  const scroll = useCallback((direction: -1 | 1) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollBy({
      left: direction * stepFor(track.clientWidth),
      behavior: 'smooth',
    });
  }, []);

  useEffect(() => {
    syncArrows();
    const onResize = () => syncArrows();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [syncArrows, movies]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    // Last known cursor position, used when a wheel event carries no
    // coordinates (some TV browsers dispatch synthesized edge wheels at 0/0).
    const pointer = { x: 0, y: 0 };

    const onPointerMove = (event: MouseEvent) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
    };

    const onWheel = (event: WheelEvent) => {
      const rect = track.getBoundingClientRect();
      const plan = planEdgeScroll(
        {
          viewportWidth: document.documentElement.clientWidth,
          rowWidth: rect.width,
          rowTop: rect.top,
          rowBottom: rect.bottom,
        },
        {
          clientX: event.clientX || pointer.x,
          clientY: event.clientY || pointer.y,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
        },
      );

      if (!plan.applies) return;
      // Consume the gesture even at the end of the row: letting it fall
      // through would jump the page instead of doing nothing.
      event.preventDefault();
      if (plan.direction === 0) return;
      track.scrollBy({
        left: plan.direction * plan.step,
        behavior: 'smooth',
      });
    };

    window.addEventListener('mousemove', onPointerMove, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('mousemove', onPointerMove);
      window.removeEventListener('wheel', onWheel);
    };
  }, []);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Progressive enhancement for keyboards (PC, phase-2 native clients).
    if (event.key === 'ArrowLeft') scroll(-1);
    else if (event.key === 'ArrowRight') scroll(1);
  };

  return (
    <section className="row" aria-label={title}>
      <h2 className="row__title">{title}</h2>
      <div className="row__shell">
        <button
          type="button"
          className="scroll-arrow row__arrow row__arrow--back"
          onClick={() => scroll(-1)}
          disabled={!arrows.back}
          aria-label={`Scroll ${title} backwards`}
        >
          <svg
            className="scroll-arrow__icon"
            viewBox="0 0 24 24"
            aria-hidden="true"
            focusable="false"
          >
            <path
              d="M15 5 8 12l7 7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div
          className="row__track"
          ref={trackRef}
          onScroll={syncArrows}
          onKeyDown={onKeyDown}
          role="list"
        >
          {movies.length === 0 ? (
            <p className="notice">{emptyLabel ?? 'Nothing here yet.'}</p>
          ) : (
            movies.map((movie) => (
              <div className="row__item" role="listitem" key={movie.id}>
                <MovieCard movie={movie} />
              </div>
            ))
          )}
        </div>
        <button
          type="button"
          className="scroll-arrow row__arrow row__arrow--forward"
          onClick={() => scroll(1)}
          disabled={!arrows.forward}
          aria-label={`Scroll ${title} forwards`}
        >
          <svg
            className="scroll-arrow__icon scroll-arrow__icon--forward"
            viewBox="0 0 24 24"
            aria-hidden="true"
            focusable="false"
          >
            <path
              d="M15 5 8 12l7 7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
    </section>
  );
}
