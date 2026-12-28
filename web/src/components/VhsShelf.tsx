import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { LibraryItem, UserList } from '../lib/api';
import {
  listMovieCount,
  needsShelfCarousel,
  shelfArrows,
  shelfRevealTarget,
  shelfScrollTarget,
  vhsColorFor,
  type ShelfArrows,
  type VhsDragPayload,
} from '../lib/vhs';
import { VhsCassette } from './VhsCassette';

interface VhsShelfProps {
  lists: readonly UserList[];
  items: readonly LibraryItem[];
  activeListId: number | null;
  /**
   * L9: `0` while idle; a fresh positive run id while the 300 ms scanlines
   * overlay of an A→B list change is playing (a new id restarts it).
   */
  glitchRun: number;
  onSelect: (list: UserList) => void;
  onDropMovie: (list: UserList, payload: VhsDragPayload) => void;
}

const NO_ARROWS: ShelfArrows = { canPrev: false, canNext: false };

/**
 * The wooden shelf of VHS cassettes, one per user list (L7). Six cassettes
 * fit at 1240px; beyond that (or on a narrow window) the shelf becomes a
 * carousel: a keyboard-focusable scroll strip with accessible left/right
 * buttons and scroll snapping. The selected cassette is scrolled into view
 * horizontally on mount and when it changes — also when coming back from a
 * movie — touching only the strip's `scrollLeft`, never the document (L8).
 */
export function VhsShelf({
  lists,
  items,
  activeListId,
  glitchRun,
  onSelect,
  onDropMovie,
}: VhsShelfProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [arrows, setArrows] = useState<ShelfArrows>(NO_ARROWS);
  const [overflowing, setOverflowing] = useState(false);

  const measure = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    setArrows(
      shelfArrows(track.scrollLeft, track.clientWidth, track.scrollWidth),
    );
    setOverflowing(track.scrollWidth > track.clientWidth + 1);
  }, []);

  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure, lists.length]);

  // L8: the selected cassette must be visible even when it sits past the
  // first carousel page (e.g. returning from a movie with `?list=`).
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || activeListId === null) return;
    const cassette = Array.from(
      track.querySelectorAll<HTMLElement>('[data-list-id]'),
    ).find((element) => element.dataset.listId === String(activeListId));
    if (!cassette) return;
    const target = shelfRevealTarget(
      cassette.offsetLeft,
      cassette.offsetWidth,
      track.scrollLeft,
      track.clientWidth,
      track.scrollWidth,
    );
    if (Math.abs(target - track.scrollLeft) > 1) {
      track.scrollLeft = target;
    }
    measure();
  }, [activeListId, lists.length, measure]);

  function scrollByWindow(direction: -1 | 1): void {
    const track = trackRef.current;
    if (!track) return;
    const target = shelfScrollTarget(
      track.scrollLeft,
      track.clientWidth,
      track.scrollWidth,
      direction,
    );
    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.scrollTo({ left: target, behavior: reduced ? 'auto' : 'smooth' });
  }

  const carousel = needsShelfCarousel(lists.length) || overflowing;

  return (
    <div className={`vhs-shelf${carousel ? ' vhs-shelf--carousel' : ''}`}>
      {carousel && (
        <button
          type="button"
          className="btn btn--ghost vhs-shelf__arrow vhs-shelf__arrow--prev"
          onClick={() => scrollByWindow(-1)}
          disabled={!arrows.canPrev}
          aria-label="Scroll lists left"
        >
          ‹
        </button>
      )}
      <div
        className="vhs-shelf__track"
        ref={trackRef}
        role="list"
        aria-label="Your lists"
        tabIndex={0}
        onScroll={measure}
      >
        {lists.map((list) => (
          <VhsCassette
            key={list.id}
            list={list}
            color={vhsColorFor(list.id)}
            count={listMovieCount(items, list.id)}
            active={list.id === activeListId}
            onSelect={onSelect}
            onDropMovie={onDropMovie}
          />
        ))}
      </div>
      {carousel && (
        <button
          type="button"
          className="btn btn--ghost vhs-shelf__arrow vhs-shelf__arrow--next"
          onClick={() => scrollByWindow(1)}
          disabled={!arrows.canNext}
          aria-label="Scroll lists right"
        >
          ›
        </button>
      )}
      {glitchRun > 0 && (
        <span
          key={glitchRun}
          className="vhs-shelf__scanlines"
          aria-hidden="true"
        />
      )}
    </div>
  );
}
