import type { StateBadge } from '../lib/library';

/** One status pill: icon + label + tone, never colour alone (S3). */
export function StatePill({ badge }: { badge: StateBadge }) {
  return (
    <span className={`badge badge--${badge.tone}`}>
      <span className="badge__icon" aria-hidden="true">
        {badge.icon}
      </span>
      {badge.label}
    </span>
  );
}
