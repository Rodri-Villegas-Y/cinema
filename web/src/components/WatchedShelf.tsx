import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { WatchedFilm } from '../lib/api';
import { shelfArrows, shelfScrollTarget, type ShelfArrows } from '../lib/vhs';
import type { WatchedMonthShelf } from '../lib/watched-shelf';
import { WatchedPiece } from './WatchedPiece';

interface WatchedShelfProps {
  shelf: WatchedMonthShelf;
  onOpenFilm?: (film: WatchedFilm, trigger: HTMLButtonElement) => void;
}

const NO_ARROWS: ShelfArrows = { canPrev: false, canNext: false };

function ArrowIcon({ forward = false }: { forward?: boolean }) {
  return (
    <svg
      className={`scroll-arrow__icon${forward ? ' scroll-arrow__icon--forward' : ''}`}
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
  );
}

/**
 * One release month of the watched shelf (S6, S7): a single horizontal line of pieces.
 * When they do not fit, the line is a carousel with the app's shared arrows,
 * which hide at the edges (and altogether when everything fits).
 */
export function WatchedShelf({ shelf, onOpenFilm }: WatchedShelfProps) {
  const trackRef = useRef<HTMLUListElement | null>(null);
  const [arrows, setArrows] = useState<ShelfArrows>(NO_ARROWS);
  const headingId = `wshelf-${shelf.key}`;
  const count = shelf.films.length;

  const measure = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const next = shelfArrows(
      track.scrollLeft,
      track.clientWidth,
      track.scrollWidth,
    );
    setArrows((prev) =>
      prev.canPrev === next.canPrev && prev.canNext === next.canNext
        ? prev
        : next,
    );
  }, []);

  useLayoutEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure, count]);

  function scroll(direction: -1 | 1): void {
    const track = trackRef.current;
    if (!track) return;
    const reduced = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    track.scrollTo({
      left: shelfScrollTarget(
        track.scrollLeft,
        track.clientWidth,
        track.scrollWidth,
        direction,
      ),
      behavior: reduced ? 'auto' : 'smooth',
    });
  }

  return (
    <section className="wshelf" aria-labelledby={headingId}>
      <div className="wshelf__head">
        <h2 className="wshelf__title" id={headingId}>
          {shelf.label}
        </h2>
        <span className="wshelf__rule" aria-hidden="true" />
        <span className="wshelf__count">
          {count} film{count === 1 ? '' : 's'}
        </span>
      </div>
      <div className="wshelf__strip">
        <button
          type="button"
          className="scroll-arrow wshelf__arrow wshelf__arrow--prev"
          onClick={() => scroll(-1)}
          disabled={!arrows.canPrev}
          aria-label={`Scroll ${shelf.label} left`}
        >
          <ArrowIcon />
        </button>
        <ul className="wshelf__list" ref={trackRef} onScroll={measure}>
          {shelf.films.map((film) => (
            <li key={film.tmdbId} className="wshelf__item">
              <WatchedPiece
                film={film}
                onOpen={
                  onOpenFilm
                    ? (trigger) => onOpenFilm(film, trigger)
                    : undefined
                }
              />
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="scroll-arrow wshelf__arrow wshelf__arrow--next"
          onClick={() => scroll(1)}
          disabled={!arrows.canNext}
          aria-label={`Scroll ${shelf.label} right`}
        >
          <ArrowIcon forward />
        </button>
      </div>
      <span className="wshelf__plank" aria-hidden="true" />
    </section>
  );
}
