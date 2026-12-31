import type { WatchedFilm } from '../lib/api';
import {
  WATCHED_SHELF_CAP,
  type WatchedDecadeShelf,
} from '../lib/watched-shelf';
import { WatchedPiece } from './WatchedPiece';

interface WatchedShelfProps {
  shelf: WatchedDecadeShelf;
  expanded?: boolean;
  onToggle?: () => void;
  onOpenFilm?: (film: WatchedFilm, trigger: HTMLButtonElement) => void;
  cap?: number;
}

/**
 * One decade of the watched shelf (T2/S3): a capped row of pieces plus a
 * keyboard button that reveals the rest of the decade. Purely props-driven:
 * the screen owns which decades are expanded and the lightbox.
 */
export function WatchedShelf({
  shelf,
  expanded = false,
  onToggle,
  onOpenFilm,
  cap = WATCHED_SHELF_CAP,
}: WatchedShelfProps) {
  const key = shelf.decade === null ? 'unknown' : String(shelf.decade);
  const headingId = `wshelf-${key}-heading`;
  const listId = `wshelf-${key}-list`;
  const hidden = Math.max(0, shelf.films.length - cap);
  const visible = expanded ? shelf.films : shelf.films.slice(0, cap);
  const countLabel = `${shelf.films.length} film${shelf.films.length === 1 ? '' : 's'}`;

  return (
    <section className="wshelf" aria-labelledby={headingId}>
      <div className="wshelf__head">
        <h2 className="wshelf__title" id={headingId}>
          {shelf.label}
        </h2>
        <span className="wshelf__count">{countLabel}</span>
      </div>
      <ul className="wshelf__list" id={listId}>
        {visible.map((film) => (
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
      {hidden > 0 && (
        <button
          type="button"
          className="btn btn--ghost wshelf__more"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={onToggle}
        >
          {expanded
            ? 'Show fewer in this decade'
            : `+${hidden} more in this decade`}
        </button>
      )}
      <span className="wshelf__plank" aria-hidden="true" />
    </section>
  );
}
