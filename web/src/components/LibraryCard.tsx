import { useEffect, useRef, useState } from 'react';
import type { LibraryItem, MediaState } from '../lib/api';
import {
  isPlayable,
  mediaStateLabel,
  subtitleStateLabel,
} from '../lib/library';
import { movieHref, watchHref } from '../lib/routes';
import { navigate } from '../lib/use-route';

/** Badge colour per media state: green ready, blue in flight, red failed. */
function stateTone(state: MediaState): string {
  if (state === 'ready') return 'badge--ready';
  if (
    state === 'requested' ||
    state === 'searching' ||
    state === 'downloading' ||
    state === 'importing'
  ) {
    return 'badge--busy';
  }
  if (state === 'stalled' || state === 'no-torrent-found') return 'badge--warn';
  return 'badge--error';
}

interface LibraryCardProps {
  item: LibraryItem;
  onDelete: () => void;
}

/**
 * One library row: the title opens the detail page, and a ready item gets a
 * big Play button. Every action is a `<button>` (pointer-first for the TV).
 * Delete is two-step: the first tap arms it, the second confirms (it resets
 * after a few seconds).
 */
export function LibraryCard({ item, onDelete }: LibraryCardProps) {
  const playable = isPlayable(item);
  const [confirming, setConfirming] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  function handleDelete(): void {
    if (!confirming) {
      setConfirming(true);
      timer.current = window.setTimeout(() => setConfirming(false), 5000);
      return;
    }
    if (timer.current !== null) window.clearTimeout(timer.current);
    setConfirming(false);
    onDelete();
  }

  return (
    <article className="libcard">
      <button
        type="button"
        className="libcard__title"
        onClick={() => navigate(movieHref(item.tmdbId))}
        title={`Open ${item.title}`}
      >
        <span className="libcard__name">{item.title}</span>
        <span className="libcard__meta">{item.year ?? '—'}</span>
      </button>

      <div className="libcard__states">
        <span className={`badge ${stateTone(item.mediaState)}`}>
          {mediaStateLabel(item.mediaState)}
        </span>
        <span className="badge">{subtitleStateLabel(item.subtitleState)}</span>
      </div>

      <div className="libcard__actions">
        <span className="libcard__quality">
          {item.selectedQuality ?? item.qualityProfile}
        </span>
        {playable ? (
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => navigate(watchHref(item.id))}
            aria-label={`Play ${item.title}`}
          >
            ▶ Play
          </button>
        ) : (
          <span className="libcard__hint">
            Play unlocks when the media is ready
          </span>
        )}
      </div>

      <button
        type="button"
        className={`libcard__delete${confirming ? ' libcard__delete--confirm' : ''}`}
        onClick={handleDelete}
        aria-label={`Delete ${item.title}`}
      >
        {confirming ? 'Confirm delete' : 'Delete'}
      </button>
    </article>
  );
}
