import type { ReactNode } from 'react';
import type { Availability, LibraryItem } from '../lib/api';
import {
  errorLabel,
  itemBadge,
  releaseLine,
  subtitleBadge,
  upgradeLabel,
  type BadgeTone,
  type StateBadge,
} from '../lib/library';
import type { AsyncState } from '../lib/use-async';
import { DownloadProgressBar } from './DownloadProgress';
import { StatePill } from './StatePill';
import '../movie-status.css';

/** One status line: its name and the badge that reports it. */
interface Row {
  name: 'Releases' | 'Download' | 'Subtitles';
  badge: StateBadge;
}

const ICONS: Record<Row['name'], ReactNode> = {
  Releases: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4" />
    </>
  ),
  Download: <path d="M12 3v12m-5-5 5 5 5-5M4 20h16" />,
  Subtitles: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M10.5 10.5a2 2 0 1 0 0 3M17 10.5a2 2 0 1 0 0 3" />
    </>
  ),
};

/** The answer of the on-demand indexer check. */
function releasesRow(state: AsyncState<Availability>): Row {
  // Releases are about the media; StatePill only reads tone, icon and label.
  const row = (tone: BadgeTone, label: string, icon: string): Row => ({
    name: 'Releases',
    badge: { kind: 'media', tone, label, icon },
  });
  if (state.status === 'loading') return row('muted', 'Checking…', '…');
  if (state.status === 'error') return row('error', 'Check failed', '⚠');
  const { available, candidates } = state.data;
  return available
    ? row('ready', `${candidates.length} available`, '✓')
    : row('warn', 'Not found', '⚠');
}

/**
 * The status panel of the movie detail: releases, download and subtitles as
 * themed badges. The item error and the download/upgrade progress sit inside
 * the Download row. An untracked movie has neither a download nor subtitles.
 */
export function MovieStatus({
  availability,
  tracked,
}: {
  availability: AsyncState<Availability>;
  tracked: LibraryItem | null;
}) {
  const rows: Row[] = [
    releasesRow(availability),
    {
      name: 'Download',
      badge: itemBadge(tracked),
    },
    {
      name: 'Subtitles',
      badge: subtitleBadge(tracked?.subtitleState ?? 'none'),
    },
  ];
  // S8: a better version runs next to the playable file, never instead of it.
  const upgrading = upgradeLabel(tracked?.upgrade);
  const hasDetail = Boolean(tracked?.error || tracked?.progress || upgrading);
  return (
    <div className="mstat" role="status">
      <p className="mstat__head">Status</p>
      <ul className="mstat__rows">
        {rows.map((row) => (
          <li key={row.name} className="mstat__row">
            <svg
              className="mstat__icon"
              viewBox="0 0 24 24"
              width="20"
              height="20"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {ICONS[row.name]}
            </svg>
            <span className="mstat__label">{row.name}</span>
            <StatePill badge={row.badge} />
            {row.name === 'Download' && hasDetail && (
              <div className="mstat__detail">
                {tracked?.error && (
                  <p className="mstat__note">{errorLabel(tracked.error)}</p>
                )}
                {tracked?.progress && (
                  <DownloadProgressBar
                    progress={tracked.progress}
                    release={releaseLine(tracked)}
                  />
                )}
                {upgrading && (
                  <>
                    <p className="mstat__note">{upgrading}</p>
                    {tracked?.upgrade?.progress && (
                      <DownloadProgressBar
                        progress={tracked.upgrade.progress}
                        release={tracked.upgradeTitle}
                      />
                    )}
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
