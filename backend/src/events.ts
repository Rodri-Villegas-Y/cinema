/**
 * Per-item activity log (T17, L51).
 *
 * Every stage of an item's life leaves one short English sentence here:
 * requested, release picked, torrent added, metadata received, importing,
 * ready, and the subtitle pipeline's progress. The point is that the user can
 * tell a stuck item from a working one without reading the backend log.
 *
 * The store is deliberately blunt: it never throws at its callers (an emitter
 * runs inside a state-machine transition, which must not fail because the log
 * did), keeps only the newest `MAX_EVENTS_PER_ITEM` rows per item, and never
 * lets a message grow into a payload.
 *
 * Nothing secret may be written here — no API keys, no magnet urls, no info
 * hashes with credentials, no absolute paths (a basename only).
 */

import type { Db } from './db.js';
import type { WsEvent } from './ws.js';

/** The four stages an item goes through. */
export const EVENT_STAGES = [
  'request',
  'download',
  'import',
  'subtitles',
] as const;

export type EventStage = (typeof EVENT_STAGES)[number];

/** `warn`/`error` get their own colour in the UI. */
export const EVENT_LEVELS = ['info', 'warn', 'error'] as const;

export type EventLevel = (typeof EVENT_LEVELS)[number];

/** Longest stored message; a log line is a sentence, not a dump. */
export const MAX_MESSAGE_LENGTH = 300;

/** Newest events kept per item; older ones are pruned on write. */
export const MAX_EVENTS_PER_ITEM = 500;

/** How many events the read route returns by default. */
export const DEFAULT_EVENT_LIMIT = 200;

export interface ItemEvent {
  id: number;
  itemId: number;
  at: number;
  stage: EventStage;
  level: EventLevel;
  message: string;
}

export interface EventsOptions {
  db: Db;
  /** WebSocket hub sink: `item.event` for the live view (optional). */
  broadcast?: (event: WsEvent) => void;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

export interface Events {
  /** Record one line for an item; an unknown item id is ignored. */
  add(
    itemId: number,
    stage: EventStage,
    message: string,
    level?: EventLevel,
  ): void;
  /** The newest `limit` events of the item, oldest → newest. */
  list(itemId: number, limit?: number): ItemEvent[];
}

interface EventRow {
  id: number;
  item_id: number;
  at: number;
  stage: string;
  level: string;
  message: string;
}

function mapRow(row: EventRow): ItemEvent {
  return {
    id: row.id,
    itemId: row.item_id,
    at: row.at,
    stage: row.stage as EventStage,
    level: row.level as EventLevel,
    message: row.message,
  };
}

export function createEvents(options: EventsOptions): Events {
  const { db } = options;
  const broadcast = options.broadcast;
  const now = options.now ?? (() => Date.now());

  function read(id: number): ItemEvent | null {
    const row = db
      .prepare('SELECT * FROM item_events WHERE id = ?')
      .get(id) as EventRow | undefined;
    return row ? mapRow(row) : null;
  }

  return {
    add(itemId, stage, message, level = 'info') {
      try {
        const exists = db
          .prepare('SELECT 1 FROM items WHERE id = ?')
          .get(itemId);
        if (!exists) return;

        const result = db
          .prepare(
            'INSERT INTO item_events (item_id, at, stage, level, message) ' +
              'VALUES (?, ?, ?, ?, ?)',
          )
          .run(
            itemId,
            now(),
            stage,
            level,
            message.trim().slice(0, MAX_MESSAGE_LENGTH),
          );

        // Keep the table bounded: only the newest events of an item survive.
        db.prepare(
          'DELETE FROM item_events WHERE item_id = ? AND id NOT IN (' +
            'SELECT id FROM item_events WHERE item_id = ? ' +
            'ORDER BY id DESC LIMIT ?)',
        ).run(itemId, itemId, MAX_EVENTS_PER_ITEM);

        const event = read(Number(result.lastInsertRowid));
        if (event) broadcast?.({ type: 'item.event', itemId, event });
      } catch {
        // A log line must never break the transition that produced it.
      }
    },

    list(itemId, limit = DEFAULT_EVENT_LIMIT) {
      const capped = Math.max(1, Math.min(limit, MAX_EVENTS_PER_ITEM));
      const rows = db
        .prepare(
          'SELECT * FROM item_events WHERE item_id = ? ORDER BY id DESC LIMIT ?',
        )
        .all(itemId, capped) as EventRow[];
      return rows.reverse().map(mapRow);
    },
  };
}
