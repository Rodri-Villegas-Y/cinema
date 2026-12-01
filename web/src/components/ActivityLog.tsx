/**
 * "Activity" section of a library item (T17, L51).
 *
 * The backend records one line per transition (requested, release picked,
 * torrent added, metadata received, imported, ready, subtitle stages…). The
 * It is an accordion, closed by default: nobody wants the log all the time.
 * Nothing is fetched until it is opened; once open it refreshes when the
 * backend pushes an `item.event` for this item (L53), with a slow poll as a
 * safety net while the item can still move.
 */

import { useEffect, useState } from 'react';
import { useLiveVersion } from '../lib/live';
import { api, type ItemEvent, type LibraryItem } from '../lib/api';
import {
  formatEventTime,
  isTerminal,
  levelClass,
  newestFirst,
} from '../lib/activity';

export function ActivityLog({ item }: { item: LibraryItem }) {
  const itemId = item.id;
  const terminal = isTerminal(item);
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<ItemEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  const live = useLiveVersion(['item.event'], itemId);

  useEffect(() => {
    if (!open) return;
    let alive = true;

    const load = (): void => {
      api.itemEvents(itemId).then(
        (body) => {
          if (!alive) return;
          setEvents(body.events);
          setFailed(false);
        },
        () => {
          if (alive) setFailed(true);
        },
      );
    };

    void load();
    // `live` bumps on a push or on the 5 s polling fallback (lib/live.ts),
    // so the open log refetches itself; `terminal` also restarts the effect
    // when the item reaches a rest state.
    return () => {
      alive = false;
    };
  }, [itemId, terminal, open, live]);

  const listed = events === null ? [] : newestFirst(events);

  return (
    <section className="activity" aria-label="Activity log">
      <button
        type="button"
        className="activity__toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="activity__chevron" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
        Activity
        {open && events !== null ? ` (${events.length})` : ''}
      </button>
      {open && failed && (
        <p className="hint hint--warn" role="status">
          Could not load the activity log
        </p>
      )}
      {open && events === null && !failed && (
        <p className="hint hint--muted" role="status">
          Loading…
        </p>
      )}
      {open && events !== null && listed.length === 0 && (
        <p className="hint hint--muted" role="status">
          Nothing recorded yet.
        </p>
      )}
      {open && listed.length > 0 && (
        <ol className="activity__list">
          {listed.map((event) => (
            <li
              key={event.id}
              className={`activity__row ${levelClass(event.level)}`}
            >
              <span className="activity__time">{formatEventTime(event.at)}</span>
              <span className="activity__message">{event.message}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
