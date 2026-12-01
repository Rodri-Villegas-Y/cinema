/**
 * "Activity" section of a library item (T17, L51).
 *
 * The backend records one line per transition (requested, release picked,
 * torrent added, metadata received, imported, ready, subtitle stages…). The
 * app has no WebSocket client, so the list is refreshed by polling — but only
 * while the item can still move: a finished item is fetched once.
 *
 * Pointer-first: nothing here needs a click or a key.
 */

import { useEffect, useState } from 'react';
import { api, type ItemEvent, type LibraryItem } from '../lib/api';
import {
  ACTIVITY_POLL_MS,
  formatEventTime,
  isTerminal,
  levelClass,
  newestFirst,
} from '../lib/activity';

export function ActivityLog({ item }: { item: LibraryItem }) {
  const itemId = item.id;
  const terminal = isTerminal(item);
  const [events, setEvents] = useState<ItemEvent[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setInterval> | undefined;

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
    // Polling stops by itself once the item is terminal (the item prop is a
    // dependency, so the effect restarts when the state changes).
    if (!terminal) timer = setInterval(load, ACTIVITY_POLL_MS);

    return () => {
      alive = false;
      if (timer !== undefined) clearInterval(timer);
    };
  }, [itemId, terminal]);

  const listed = events === null ? [] : newestFirst(events);

  return (
    <section className="activity" aria-label="Activity log">
      <h2 className="activity__title">Activity</h2>
      {failed && (
        <p className="hint hint--warn" role="status">
          Could not load the activity log
        </p>
      )}
      {events === null && !failed && (
        <p className="hint hint--muted" role="status">
          Loading…
        </p>
      )}
      {events !== null && listed.length === 0 && (
        <p className="hint hint--muted" role="status">
          Nothing recorded yet.
        </p>
      )}
      {listed.length > 0 && (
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
