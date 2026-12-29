import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LibraryItem, UserList } from '../lib/api';
import {
  VHS_INTERFERENCE_MS,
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
 * The shelf of VHS cassettes, one per user list (L7). Six cassettes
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

  const carousel = needsShelfCarousel(lists.length) || overflowing;
  const counts = useMemo(
    () => lists.map((list) => listMovieCount(items, list.id)),
    [items, lists],
  );

  const measure = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const next = shelfArrows(track.scrollLeft, track.clientWidth, track.scrollWidth);
    setArrows((prev) =>
      prev.canPrev === next.canPrev && prev.canNext === next.canNext ? prev : next,
    );
    setOverflowing(track.scrollWidth > track.clientWidth + 1);
  }, []);

  // L8: the selected cassette must be visible even when it sits past the
  // first carousel page (e.g. returning from a movie with `?list=`).
  const reveal = useCallback(() => {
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
      // An edge-aligned target may snap backwards and clip the selection.
      // Center only when a reveal is needed; the browser clamps both ends.
      track.scrollLeft =
        cassette.offsetLeft + (cassette.offsetWidth - track.clientWidth) / 2;
    }
  }, [activeListId]);

  // Overlay arrows do not change the track width. Reveal the selection on
  // layout changes, never during manual scrolling.
  useLayoutEffect(() => {
    function layout() {
      reveal();
      measure();
    }
    layout();
    window.addEventListener('resize', layout);
    return () => window.removeEventListener('resize', layout);
  }, [carousel, lists, measure, reveal]);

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

  return (
    <div className={`vhs-shelf${carousel ? ' vhs-shelf--carousel' : ''}`}>
      {carousel && (
        <button
          type="button"
          className="scroll-arrow vhs-shelf__arrow vhs-shelf__arrow--prev"
          onClick={() => scrollByWindow(-1)}
          disabled={!arrows.canPrev}
          aria-label="Scroll lists left"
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
      )}
      <div
        className="vhs-shelf__track"
        ref={trackRef}
        role="list"
        aria-label="Your lists"
        tabIndex={0}
        onScroll={measure}
      >
        {lists.map((list, index) => (
          <VhsCassette
            key={list.id}
            list={list}
            color={vhsColorFor(list.id)}
            count={counts[index]}
            active={list.id === activeListId}
            onSelect={onSelect}
            onDropMovie={onDropMovie}
          />
        ))}
      </div>
      {carousel && (
        <button
          type="button"
          className="scroll-arrow vhs-shelf__arrow vhs-shelf__arrow--next"
          onClick={() => scrollByWindow(1)}
          disabled={!arrows.canNext}
          aria-label="Scroll lists right"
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
      )}
      {glitchRun > 0 && (
        <span
          key={glitchRun}
          className="vhs-shelf__scanlines"
          style={{ animationDuration: `${VHS_INTERFERENCE_MS}ms` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
