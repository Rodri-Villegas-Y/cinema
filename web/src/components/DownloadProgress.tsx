import type { DownloadProgress } from '../lib/api';
import { etaLabel, progressLabel, progressPercent } from '../lib/library';

/**
 * Download bar (S2): percent, downloaded/total size and, when qBittorrent has
 * an estimate, the time left. The bar carries `role="progressbar"` and
 * `aria-valuenow`, so the state is readable without seeing the fill. `release`
 * is the line naming the release, which only the detail page shows.
 */
export function DownloadProgressBar({
  progress,
  release = null,
}: {
  progress: DownloadProgress;
  release?: string | null;
}) {
  const percent = progressPercent(progress);
  const text = progressLabel(progress);
  const eta = etaLabel(progress.etaSeconds);

  return (
    <div className="prog">
      <div
        className="prog__bar"
        role="progressbar"
        aria-label="Download progress"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={eta ? `${text} · ${eta}` : text}
      >
        <span className="prog__fill" style={{ width: `${percent}%` }} />
      </div>
      <div className="prog__meta">
        <span>{text}</span>
        {eta && <span>{eta}</span>}
      </div>
      {release && <p className="prog__saved">{release}</p>}
    </div>
  );
}
