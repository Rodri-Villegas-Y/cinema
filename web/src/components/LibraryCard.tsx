import { useEffect, useRef, useState } from 'react';
import type { LibraryItem } from '../lib/api';
import { posterUrl } from '../lib/images';
import {
  isPlayable,
  mediaBadge,
  subtitleBadge,
  type StateBadge,
} from '../lib/library';
import { movieHref, watchHref } from '../lib/routes';
import { navigate } from '../lib/use-route';
import { DownloadProgressBar } from './DownloadProgress';

/** One status pill: icon + label + tone, never colour alone (S3). */
function BadgePill({ badge }: { badge: StateBadge }) {
  return (
    <span className={`badge badge--${badge.tone}`}>
      <span className="badge__icon" aria-hidden="true">
        {badge.icon}
      </span>
      {badge.label}
    </span>
  );
}

interface LibraryCardProps {
  item: LibraryItem;
  onDelete: () => void;
}

/**
 * One library card: the poster (S5), the title, the two independent state
 * pills (media + subtitles, S3), the download bar while it downloads (S2) and
 * a ready item's big Play button. Every action is a `<button>` (pointer-first
 * for the TV). Delete is two-step: the first tap arms it, the second confirms
 * (it resets after a few seconds).
 */
export function LibraryCard({ item, onDelete }: LibraryCardProps) {
  const playable = isPlayable(item);
  const poster = posterUrl(item.posterPath);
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
        className="libcard__poster"
        onClick={() => navigate(movieHref(item.tmdbId))}
        aria-label={`Open ${item.title}`}
        title={`Open ${item.title}`}
      >
        {poster ? (
          <img src={poster} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="card__placeholder">No poster</span>
        )}
      </button>

      <div className="libcard__body">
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
          <BadgePill badge={mediaBadge(item.mediaState)} />
          <BadgePill badge={subtitleBadge(item.subtitleState)} />
        </div>

        {item.progress && <DownloadProgressBar progress={item.progress} />}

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
      </div>
    </article>
  );
}
