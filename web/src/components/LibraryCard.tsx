import type { LibraryItem } from '../lib/api';
import { posterUrl } from '../lib/images';
import {
  isPlayable,
  mediaBadge,
  needsDownload,
  subtitleBadge,
  upgradeLabel,
  type StateBadge,
} from '../lib/library';
import { movieHref, watchHref } from '../lib/routes';
import { navigate } from '../lib/use-route';
import { DownloadProgressBar } from './DownloadProgress';
import { WatchedPill } from './WatchedPill';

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
  /** True when the movie was marked watched (S19): an eye pill on the poster. */
  watched?: boolean;
  /** Opens the S7 remove dialog; the card itself never deletes anything. */
  onRemove: () => void;
  /** Asks the backend to download an item that was added without one (S6). */
  onDownload: () => void;
}

/**
 * One library card: the poster (S5), the title, the two independent state
 * pills (media + subtitles, S3), the download bar while it downloads (S2) and
 * the action that fits the state — Play when the media is ready, Download for
 * a movie that is only in the library (S6). Remove asks what to delete (S7).
 * Every action is a `<button>` (pointer-first for the TV).
 */
export function LibraryCard({
  item,
  watched = false,
  onRemove,
  onDownload,
}: LibraryCardProps) {
  const playable = isPlayable(item);
  const downloadable = needsDownload(item);
  const poster = posterUrl(item.posterPath);
  // S8: a better version on its way shows the same bar plus what it targets.
  const upgrading = upgradeLabel(item.upgrade);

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
        {watched && <WatchedPill className="card__watched" />}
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
        {upgrading && (
          <div className="libcard__upgrade">
            <span className="libcard__hint">{upgrading}</span>
            {item.upgrade?.progress && (
              <DownloadProgressBar progress={item.upgrade.progress} />
            )}
          </div>
        )}

        <div className="libcard__actions">
          <span className="libcard__quality">
            {item.selectedQuality ?? item.qualityProfile}
          </span>
          {playable && (
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => navigate(watchHref(item.id))}
              aria-label={`Play ${item.title}`}
            >
              ▶ Play
            </button>
          )}
          {downloadable && (
            <button
              type="button"
              className="btn btn--primary"
              onClick={onDownload}
              aria-label={`Download ${item.title}`}
              title="Search indexers and start the download"
            >
              ↓ Download
            </button>
          )}
          {!playable && !downloadable && (
            <span className="libcard__hint">
              Play unlocks when the media is ready
            </span>
          )}
        </div>

        <button
          type="button"
          className="libcard__delete"
          onClick={onRemove}
          aria-label={`Remove ${item.title} from library`}
        >
          Remove
        </button>
      </div>
    </article>
  );
}
