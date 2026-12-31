import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from './config.js';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'sessions',
    sql: `
      CREATE TABLE sessions (
        token TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: 'items',
    sql: `
      CREATE TABLE items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tmdb_id INTEGER NOT NULL,
        imdb_id TEXT,
        media_type TEXT NOT NULL DEFAULT 'movie',
        title TEXT NOT NULL,
        year INTEGER,
        media_state TEXT NOT NULL DEFAULT 'requested',
        subtitle_state TEXT NOT NULL DEFAULT 'pending',
        quality_profile TEXT NOT NULL DEFAULT 'auto',
        selected_title TEXT,
        selected_info_hash TEXT,
        selected_quality TEXT,
        file_path TEXT,
        media_ready_at INTEGER,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX idx_items_tmdb ON items (tmdb_id, media_type);
    `,
  },
  {
    version: 3,
    name: 'item_download_path',
    sql: `
      ALTER TABLE items ADD COLUMN download_path TEXT;
    `,
  },
  {
    version: 4,
    name: 'item_selected_magnet_url',
    sql: `
      ALTER TABLE items ADD COLUMN selected_magnet_url TEXT;
    `,
  },
  {
    version: 5,
    name: 'subtitles',
    sql: `
      CREATE TABLE subtitles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER NOT NULL REFERENCES items (id) ON DELETE CASCADE,
        language TEXT NOT NULL,
        path TEXT NOT NULL,
        source TEXT NOT NULL,
        auto_generated INTEGER NOT NULL DEFAULT 0,
        offset_ms INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX idx_subtitles_item ON subtitles (item_id);

      -- Contract L22: the worker leases an item through this timestamp so a
      -- crashed worker does not strand the job.
      ALTER TABLE items ADD COLUMN subtitle_claimed_at INTEGER;
    `,
  },
  {
    version: 6,
    name: 'subtitle_retry_at',
    sql: `
      -- Contract L24 rule 7: an item whose subtitle job asked for a retry
      -- (quota exhausted, transient failure) is not claimable before this.
      ALTER TABLE items ADD COLUMN subtitle_retry_at INTEGER;
    `,
  },
  {
    version: 7,
    name: 'settings',
    sql: `
      -- T15 (L45): a small key/value store for user-editable settings
      -- (quality profile, subtitle languages, capability tier, min free GB,
      -- and the worker-reported whisper device).
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 8,
    name: 'item_original_language',
    sql: `
      -- T19 (L49): TMDB's original_language ('ko', 'en', ...). The subtitle
      -- worker transcribes with it instead of guessing from 30 s of audio.
      ALTER TABLE items ADD COLUMN original_language TEXT;
    `,
  },
  {
    version: 9,
    name: 'item_events',
    sql: `
      -- T17 (L51): the per-item activity log. One short line per transition,
      -- so a stuck item is distinguishable from a working one in the UI.
      CREATE TABLE item_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER NOT NULL REFERENCES items (id) ON DELETE CASCADE,
        at INTEGER NOT NULL,
        stage TEXT NOT NULL,
        level TEXT NOT NULL DEFAULT 'info',
        message TEXT NOT NULL
      );

      CREATE INDEX idx_item_events_item ON item_events (item_id, id);
    `,
  },
  {
    version: 10,
    name: 'item_poster_path',
    sql: `
      -- T5 (S5): the TMDB poster of the item, stored when the movie is
      -- requested so the Library grid renders artwork without an upstream
      -- call. Rows created before this migration keep NULL and are
      -- backfilled lazily by GET /api/library/items.
      ALTER TABLE items ADD COLUMN poster_path TEXT;
    `,
  },
  {
    version: 11,
    name: 'item_archive',
    sql: `
      -- T7 (S6/S7): a movie can leave the library while some of its files stay
      -- on disk (kept subtitles, or the video itself). The row survives as an
      -- archived item so re-adding the movie reuses what was kept, but it is
      -- not listed, not counted and gets no subtitle job.
      ALTER TABLE items ADD COLUMN archived_at INTEGER;

      -- A track the user chose to keep when the movie left the library: it is
      -- offered again when the movie comes back and a later worker result can
      -- never silently drop it.
      ALTER TABLE subtitles ADD COLUMN kept INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 12,
    name: 'item_upgrade',
    sql: `
      -- S8: "look for a better version" runs a second download while the
      -- current video stays playable, so its state cannot live in the media
      -- fields (media_state is 'ready' the whole time). When the new file is
      -- imported the upgrade fields become the item's own, and the old file
      -- and torrent are removed.
      ALTER TABLE items ADD COLUMN upgrade_state TEXT;
      ALTER TABLE items ADD COLUMN upgrade_title TEXT;
      ALTER TABLE items ADD COLUMN upgrade_info_hash TEXT;
      ALTER TABLE items ADD COLUMN upgrade_magnet_url TEXT;
      ALTER TABLE items ADD COLUMN upgrade_quality TEXT;
      ALTER TABLE items ADD COLUMN upgrade_download_path TEXT;
    `,
  },
  {
    version: 13,
    name: 'watched',
    sql: `
      -- S19: watched lives in Cinema (not in a TMDB account) and is keyed by
      -- the TMDB movie, so it works for a movie that is not in the library
      -- and survives the item leaving it.
      CREATE TABLE watched (
        tmdb_id INTEGER PRIMARY KEY,
        watched_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 14,
    name: 'lists',
    sql: `
      -- Movie lists (odd/tasks/movie-lists.md, T1/S1-S3): the user segments
      -- their library into named groups (e.g. 'koreanas', 'aun no salen').
      -- Membership is many-to-many; a movie can be in several lists. Deleting
      -- a list never deletes movies (they simply show unlisted again, S5);
      -- deleting a movie cascades its memberships.
      CREATE TABLE lists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE item_lists (
        item_id INTEGER NOT NULL REFERENCES items (id) ON DELETE CASCADE,
        list_id INTEGER NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (item_id, list_id)
      );

      CREATE INDEX idx_item_lists_list ON item_lists (list_id);
    `,
  },
  {
    version: 15,
    name: 'media_retry',
    sql: `
      -- Stalled auto-retry (odd/tasks/stalled-auto-retry.md, S1/S3): when the
      -- next automatic download retry is due, and when the retry window
      -- started (the cap counts from there). updated_at cannot be used as an
      -- attempt clock: any patch bumps it.
      ALTER TABLE items ADD COLUMN media_retry_at INTEGER;
      ALTER TABLE items ADD COLUMN media_retry_since INTEGER;
    `,
  },
  {
    version: 16,
    name: 'manual_release',
    sql: `
      -- Whether the user picked the release by hand (advanced download): such
      -- a run never falls back to another release, also after a restart.
      ALTER TABLE items ADD COLUMN selected_manual INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE items ADD COLUMN upgrade_manual INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 17,
    name: 'partial_download',
    sql: `
      -- The most complete unfinished download of the item, so its progress
      -- stays visible after the run gave up or qBittorrent went away.
      ALTER TABLE items ADD COLUMN partial_info_hash TEXT;
      ALTER TABLE items ADD COLUMN partial_title TEXT;
      ALTER TABLE items ADD COLUMN partial_fraction REAL;
      ALTER TABLE items ADD COLUMN partial_downloaded_bytes INTEGER;
      ALTER TABLE items ADD COLUMN partial_total_bytes INTEGER;
    `,
  },
  {
    version: 18,
    name: 'kept_entries',
    sql: `
      -- JSON array of the torrents/ entries holding kept partial data, so the
      -- orphan torrent cleanup never deletes what a retry would resume.
      ALTER TABLE items ADD COLUMN kept_entries TEXT;
    `,
  },
  {
    version: 19,
    name: 'previous_releases',
    sql: `
      -- JSON array of the releases a download was switched away from: hash,
      -- title, quality and fraction, never a magnet or a url.
      ALTER TABLE items ADD COLUMN previous_releases TEXT;
    `,
  },
  {
    version: 20,
    name: 'movie_meta',
    sql: `
      -- T1 (S1/S2/S4, odd/tasks/watched-shelf.md): cached TMDB metadata for
      -- watched movies, so the overview KPIs survive TMDB outages and do not
      -- refetch every film. fetched_at drives the 30-day TTL.
      CREATE TABLE movie_meta (
        tmdb_id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        year INTEGER,
        runtime INTEGER,
        genres TEXT NOT NULL,
        directors TEXT NOT NULL,
        cast_names TEXT NOT NULL,
        country TEXT,
        rating REAL,
        poster_path TEXT,
        fetched_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 21,
    name: 'movie_meta_release_date',
    sql: `
      -- S7 (odd/tasks/watched-shelf.md): the watched shelf groups by release
      -- month. Rows cached before only know the year, so they are marked stale
      -- and the next overview refreshes them.
      ALTER TABLE movie_meta ADD COLUMN release_date TEXT;
      UPDATE movie_meta SET fetched_at = 0;
    `,
  },
];

export type Db = Database.Database;

/** Apply any pending migrations inside a single transaction. */
export function migrate(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as { version: number }[];
  const applied = new Set(appliedRows.map((r) => r.version));
  const pending = MIGRATIONS.filter((m) => !applied.has(m.version));

  if (pending.length === 0) return;

  const apply = db.transaction((ms: Migration[]) => {
    for (const m of ms) {
      db.exec(m.sql);
      db.prepare(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
      ).run(m.version, m.name, Date.now());
    }
  });
  apply(pending);
}

/** Open a SQLite database at `filename`, run migrations, return the handle. */
export function createDb(filename: string): Db {
  const db = new Database(filename);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

/** Open the backend database from config (creates DATA_DIR if needed). */
export function openDb(config: Config): Db {
  fs.mkdirSync(config.DATA_DIR, { recursive: true });
  return createDb(path.join(config.DATA_DIR, 'cinema.db'));
}
