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

/**
 * One library row: the title opens the detail page, and a ready item gets a
 * big Play button. Every action is a `<button>` (pointer-first for the TV).
 */
export function LibraryCard({ item }: { item: LibraryItem }) {
  const playable = isPlayable(item);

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
    </article>
  );
}
