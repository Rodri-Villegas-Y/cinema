import type { LibraryItem, UserList } from '../lib/api';
import { VhsMovieGrid } from './VhsMovieGrid';

interface VhsCollectionProps {
  list: UserList;
  /** Every movie of the list. */
  items: readonly LibraryItem[];
  watched: ReadonlySet<number>;
  onClose: () => void;
  onDownload: (item: LibraryItem) => void;
}

/**
 * The open collection under the shelf (L7/L8/L9): an invisible panel (no
 * background, border or shadow) with only the collection name, its movie
 * count and a single accessible × to close it. The movies render with the
 * unchanged library cards, so download bars, subtitle pills and play keep
 * working. The parent renders it without a list `key` (L9), so shared cards
 * keep their identity across list switches and the grid never animates.
 */
export function VhsCollection({
  list,
  items,
  watched,
  onClose,
  onDownload,
}: VhsCollectionProps) {
  const movies = `${items.length} movie${items.length === 1 ? '' : 's'}`;

  return (
    <section className="vhs-collection" aria-label={`Collection ${list.name}`}>
      <div className="vhs-collection__head">
        <div className="vhs-collection__title">
          <h2 className="vhs-collection__name">{list.name}</h2>
          <p className="vhs-collection__count">{movies}</p>
        </div>
        <button
          type="button"
          className="btn btn--ghost vhs-collection__close"
          onClick={onClose}
          aria-label="Close collection"
          title="Close collection"
        >
          ✕ Close
        </button>
      </div>

      {items.length === 0 ? (
        <p className="empty-state">
          No movies in this list yet — drag a movie onto the cassette or use
          “Add to list” in a movie.
        </p>
      ) : (
        <VhsMovieGrid items={items} watched={watched} onDownload={onDownload} />
      )}
    </section>
  );
}
