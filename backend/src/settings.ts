/**
 * Settings store (T15, L45) — a small key/value table for user-editable
 * settings that override the `.env` defaults. Values are strings; each reader
 * parses and clamps them, so a malformed stored value falls back safely.
 */

import type { Db } from './db.js';

export interface SettingsStore {
  /** Stored value for `key`, or `null` when it was never set. */
  get(key: string): string | null;
  /** Store `value` (upsert). */
  set(key: string, value: string): void;
  /** Every stored key → value (for tests and diagnostics). */
  all(): Record<string, string>;
}

export function createSettings(db: Db): SettingsStore {
  const upsert = db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value, ' +
      'updated_at = excluded.updated_at',
  );

  return {
    get(key: string): string | null {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(
        key,
      ) as { value: string } | undefined;
      return row ? row.value : null;
    },

    set(key: string, value: string): void {
      upsert.run(key, value, Date.now());
    },

    all(): Record<string, string> {
      const rows = db
        .prepare('SELECT key, value FROM settings ORDER BY key')
        .all() as { key: string; value: string }[];
      const out: Record<string, string> = {};
      for (const row of rows) out[row.key] = row.value;
      return out;
    },
  };
}
