import type { WatchedOverview } from '../lib/api';
import {
  topCount,
  watchedHours,
  watchedYearRange,
  type WatchedTopCount,
} from '../lib/watched-shelf';

interface WatchedKpiProps {
  label: string;
  top: WatchedTopCount;
}

function WatchedTopKpi({ label, top }: WatchedKpiProps) {
  return (
    <>
      <b className="watchkpi__value">{top.winner ?? '—'}</b>
      <span className="watchkpi__label">{label}</span>
      <small className="watchkpi__detail">{top.detail}</small>
    </>
  );
}

/**
 * The four KPIs above the shelf (T2/S1, S3, S4): total films and hours, and
 * the top genre, director and actor. Ties are named in the detail line.
 * Purely presentational so it can be SSR-tested.
 */
export function WatchedKpis({ overview }: { overview: WatchedOverview }) {
  const range = watchedYearRange(overview.films);
  const genre = topCount(overview.genres);
  const director = topCount(overview.directors);
  const actor = topCount(overview.actors);

  return (
    <section className="watchkpis" aria-label="Watched statistics">
      <div className="watchkpi watchkpi--total">
        <b className="watchkpi__value">
          {overview.total} · {watchedHours(overview.minutes)} h
        </b>
        <span className="watchkpi__label">Films watched</span>
        {range !== null && (
          <small className="watchkpi__detail">{range}</small>
        )}
      </div>
      <div className="watchkpi watchkpi--genre">
        <WatchedTopKpi label="Top genre" top={genre} />
      </div>
      <div className="watchkpi watchkpi--director">
        <WatchedTopKpi label="Top director" top={director} />
      </div>
      <div className="watchkpi watchkpi--actor">
        <WatchedTopKpi label="Top actor" top={actor} />
      </div>
    </section>
  );
}
