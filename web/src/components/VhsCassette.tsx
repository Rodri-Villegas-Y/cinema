import { useState, type CSSProperties, type DragEvent } from 'react';
import type { UserList } from '../lib/api';
import {
  VHS_DRAG_MIME,
  VHS_HOVER_IDLE,
  decodeVhsDrag,
  vhsPointerEnter,
  vhsPointerLeave,
  vhsToggleHover,
  type VhsColor,
  type VhsDragPayload,
  type VhsHoverState,
} from '../lib/vhs';

interface VhsCassetteProps {
  list: UserList;
  /** The stable label color of the list: two stripes on the paper label. */
  color: VhsColor;
  /** How many library movies belong to this list. */
  count: number;
  /** True while this list's collection is open below the shelf. */
  active: boolean;
  onSelect: (list: UserList) => void;
  onDropMovie: (list: UserList, payload: VhsDragPayload) => void;
}

/**
 * One VHS cassette of the shelf (L7/L8): black molded shell with top flap
 * seam, inset screws, a reflective window over the two tape spools and a
 * paper label with the name in bold condensed uppercase, two colored stripes
 * and the movie count.
 *
 * Motion is driven by state, never by CSS `:hover`/`:focus-visible`: the
 * active cassette lifts and spins its reels for as long as its collection is
 * open (including when coming back from a movie), a real mouse hovering
 * previews it, and a cassette deselected under the pointer stays still until
 * the pointer leaves (L8).
 */
export function VhsCassette({
  list,
  color,
  count,
  active,
  onSelect,
  onDropMovie,
}: VhsCassetteProps) {
  const [dragOver, setDragOver] = useState(false);
  const [hover, setHover] = useState<VhsHoverState>(VHS_HOVER_IDLE);

  function carriesMovie(event: DragEvent<HTMLDivElement>): boolean {
    return Array.from(event.dataTransfer.types).includes(VHS_DRAG_MIME);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>): void {
    if (!carriesMovie(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>): void {
    const next = event.relatedTarget as Node | null;
    if (next !== null && event.currentTarget.contains(next)) return;
    setDragOver(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    if (!carriesMovie(event)) return;
    event.preventDefault();
    setDragOver(false);
    const payload = decodeVhsDrag(event.dataTransfer.getData(VHS_DRAG_MIME));
    if (payload) onDropMovie(list, payload);
  }

  const movies = `${count} movie${count === 1 ? '' : 's'}`;
  const labelStyle = {
    '--vhs-stripe': color.stripe,
    '--vhs-stripe-alt': color.stripeAlt,
  } as CSSProperties;

  return (
    <div
      className={`vhs${active ? ' vhs--active' : ''}${
        hover.preview ? ' vhs--preview' : ''
      }${dragOver ? ' vhs--drop' : ''}`}
      role="listitem"
      data-list-id={list.id}
      onPointerEnter={(event) =>
        setHover((current) => vhsPointerEnter(current, event.pointerType))
      }
      onPointerLeave={() => setHover(vhsPointerLeave())}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <button
        type="button"
        className="vhs__button"
        onClick={() => {
          setHover(vhsToggleHover(active));
          onSelect(list);
        }}
        aria-expanded={active}
        aria-label={`${list.name}, ${movies}`}
      >
        <span className="vhs__body">
          <span className="vhs__flap" aria-hidden="true" />
          <span className="vhs__screw vhs__screw--tl" aria-hidden="true" />
          <span className="vhs__screw vhs__screw--tr" aria-hidden="true" />
          <span className="vhs__screw vhs__screw--bl" aria-hidden="true" />
          <span className="vhs__screw vhs__screw--br" aria-hidden="true" />
          <span className="vhs__mark" aria-hidden="true">
            VHS
          </span>
          <span className="vhs__window" aria-hidden="true">
            <span className="vhs__reel vhs__reel--left">
              <span className="vhs__hub" />
            </span>
            <span className="vhs__reel vhs__reel--right">
              <span className="vhs__hub" />
            </span>
            <span className="vhs__glare" />
          </span>
          <span className="vhs__label" style={labelStyle}>
            <span
              className="vhs__stripe vhs__stripe--top"
              aria-hidden="true"
            />
            <span className="vhs__name">{list.name}</span>
            <span className="vhs__count">{movies}</span>
            <span
              className="vhs__stripe vhs__stripe--bottom"
              aria-hidden="true"
            />
          </span>
        </span>
        {active && (
          <span className="vhs__triangle" aria-hidden="true">
            ▼
          </span>
        )}
      </button>
    </div>
  );
}
