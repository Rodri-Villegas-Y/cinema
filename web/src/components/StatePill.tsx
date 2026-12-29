import type { StateBadge } from '../lib/library';

/**
 * S15: what a narrow pill shows instead of the full state label. Keyed by the
 * label, so releases texts (and states a later backend adds) pass unchanged.
 */
const SHORT_LABELS: Record<StateBadge['kind'], Record<string, string>> = {
  media: {
    'Searching for a release': 'Searching',
    'No release found': 'No release',
    'Download stalled': 'Stalled',
    'Release rejected': 'Rejected',
    'Not downloaded': 'Not started',
  },
  subtitles: {
    'Subtitles pending': 'Pending',
    'Looking for subtitles': 'Searching',
    'Syncing subtitles': 'Syncing',
    'Translating subtitles': 'Translating',
    'Generating subtitles': 'Generating',
    'Subtitles ready': 'Ready',
    'No subtitles': 'None',
    'Subtitles failed': 'Failed',
  },
};

/** One status pill: icon + label + tone, never colour alone (S3). */
export function StatePill({ badge }: { badge: StateBadge }) {
  const short = SHORT_LABELS[badge.kind][badge.label];
  return (
    <span
      className={`badge badge--${badge.tone}`}
      title={short ? badge.label : undefined}
    >
      <span className="badge__icon" aria-hidden="true">
        {/* CC is what tells a short subtitle label from a media one. */}
        {badge.kind === 'subtitles' ? 'CC' : badge.icon}
      </span>
      {short ? (
        <>
          <span aria-hidden="true">{short}</span>
          <span className="badge__sr">{badge.label}</span>
        </>
      ) : (
        badge.label
      )}
    </span>
  );
}
