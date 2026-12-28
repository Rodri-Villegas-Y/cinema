import type { DragEvent } from 'react';
import type { LibraryItem } from '../lib/api';
import { encodeVhsDrag, VHS_DRAG_MIME } from '../lib/vhs';
import { LibraryCard } from './LibraryCard';

interface VhsMovieGridProps {
  items: readonly LibraryItem[];
  watched: ReadonlySet<number>;
  onDownload: (item: LibraryItem) => void;
}

/**
 * The unchanged movie cards of the library, wrapped so each one can be
 * dragged onto a VHS cassette to join that list (L7). The card itself keeps
 * every control it already had: poster, state pills, download bar and play.
 */
export function VhsMovieGrid({
  items,
  watched,
  onDownload,
}: VhsMovieGridProps) {
  function handleDragStart(
    event: DragEvent<HTMLDivElement>,
    item: LibraryItem,
  ): void {
    event.dataTransfer.setData(
      VHS_DRAG_MIME,
      encodeVhsDrag({ itemId: item.id, tmdbId: item.tmdbId }),
    );
    event.dataTransfer.effectAllowed = 'copy';
  }

  return (
    <div className="libgrid vhs-movies">
      {items.map((item) => (
        <div
          key={item.id}
          className="vhs-movie"
          draggable
          onDragStart={(event) => handleDragStart(event, item)}
        >
          <LibraryCard
            item={item}
            watched={watched.has(item.tmdbId)}
            onDownload={() => onDownload(item)}
          />
        </div>
      ))}
    </div>
  );
}
