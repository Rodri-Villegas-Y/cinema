/**
 * Library storage — the `items` table is the state of every requested movie.
 *
 * Two independent state machines live on an item (see docs/ARCHITECTURE.md):
 * media (`requested → searching → downloading → importing → ready` …) and
 * subtitles (stays `pending` until T10). Subtitles never gate media.
 */

import type { Db } from './db.js';

export const MEDIA_STATES = [
  'requested',
  'searching',
  'downloading',
  'importing',
  'ready',
  'no-torrent-found',
  'stalled',
  'rejected',
  'failed',
] as const;

export type MediaState = (typeof MEDIA_STATES)[number];

export const SUBTITLE_STATES = [
  'pending',
  'searching',
  'syncing',
  'translating',
  'generating',
  'ready',
  'none',
  'failed',
] as const;

export type SubtitleState = (typeof SUBTITLE_STATES)[number];

export interface LibraryItem {
  id: number;
  tmdbId: number;
  imdbId: string | null;
  mediaType: string;
  title: string;
  year: number | null;
  mediaState: MediaState;
  subtitleState: SubtitleState;
  qualityProfile: string;
  selectedTitle: string | null;
  selectedInfoHash: string | null;
  /** The indexer's magnet (usually a Prowlarr proxy url) for that release. */
  selectedMagnetUrl: string | null;
  selectedQuality: string | null;
  /** Absolute path of the completed download (torrent content). */
  downloadPath: string | null;
  filePath: string | null;
  mediaReadyAt: number | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateItemInput {
  tmdbId: number;
  imdbId?: string | null;
  mediaType?: string;
  title: string;
  year?: number | null;
  qualityProfile?: string;
}

export interface UpdateItemInput {
  imdbId?: string | null;
  mediaState?: MediaState;
  subtitleState?: SubtitleState;
  qualityProfile?: string;
  selectedTitle?: string | null;
  selectedInfoHash?: string | null;
  selectedMagnetUrl?: string | null;
  selectedQuality?: string | null;
  downloadPath?: string | null;
  filePath?: string | null;
  mediaReadyAt?: number | null;
  error?: string | null;
}

export interface LibraryStore {
  list(): LibraryItem[];
  get(id: number): LibraryItem | null;
  findByTmdb(tmdbId: number, mediaType?: string): LibraryItem | null;
  create(input: CreateItemInput): LibraryItem;
  update(id: number, patch: UpdateItemInput): LibraryItem | null;
}

interface ItemRow {
  id: number;
  tmdb_id: number;
  imdb_id: string | null;
  media_type: string;
  title: string;
  year: number | null;
  media_state: string;
  subtitle_state: string;
  quality_profile: string;
  selected_title: string | null;
  selected_info_hash: string | null;
  selected_magnet_url: string | null;
  selected_quality: string | null;
  download_path: string | null;
  file_path: string | null;
  media_ready_at: number | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

/** Patchable column per update key — a whitelist, never built from input. */
const UPDATE_COLUMNS: Record<keyof UpdateItemInput, string> = {
  imdbId: 'imdb_id',
  mediaState: 'media_state',
  subtitleState: 'subtitle_state',
  qualityProfile: 'quality_profile',
  selectedTitle: 'selected_title',
  selectedInfoHash: 'selected_info_hash',
  selectedMagnetUrl: 'selected_magnet_url',
  selectedQuality: 'selected_quality',
  downloadPath: 'download_path',
  filePath: 'file_path',
  mediaReadyAt: 'media_ready_at',
  error: 'error',
};

function mapRow(row: ItemRow): LibraryItem {
  return {
    id: row.id,
    tmdbId: row.tmdb_id,
    imdbId: row.imdb_id,
    mediaType: row.media_type,
    title: row.title,
    year: row.year,
    mediaState: row.media_state as MediaState,
    subtitleState: row.subtitle_state as SubtitleState,
    qualityProfile: row.quality_profile,
    selectedTitle: row.selected_title,
    selectedInfoHash: row.selected_info_hash,
    selectedMagnetUrl: row.selected_magnet_url,
    selectedQuality: row.selected_quality,
    downloadPath: row.download_path,
    filePath: row.file_path,
    mediaReadyAt: row.media_ready_at,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createLibrary(db: Db): LibraryStore {
  function get(id: number): LibraryItem | null {
    const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id) as
      ItemRow | undefined;
    return row ? mapRow(row) : null;
  }

  function findByTmdb(tmdbId: number, mediaType = 'movie'): LibraryItem | null {
    const row = db
      .prepare(
        'SELECT * FROM items WHERE tmdb_id = ? AND media_type = ? ' +
          'ORDER BY id LIMIT 1',
      )
      .get(tmdbId, mediaType) as ItemRow | undefined;
    return row ? mapRow(row) : null;
  }

  return {
    list() {
      const rows = db
        .prepare('SELECT * FROM items ORDER BY updated_at DESC, id DESC')
        .all() as ItemRow[];
      return rows.map(mapRow);
    },

    get,
    findByTmdb,

    create(input: CreateItemInput) {
      const timestamp = Date.now();
      const result = db
        .prepare(
          'INSERT INTO items (' +
            'tmdb_id, imdb_id, media_type, title, year, media_state, ' +
            'subtitle_state, quality_profile, created_at, updated_at' +
            ') VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          input.tmdbId,
          input.imdbId ?? null,
          input.mediaType ?? 'movie',
          input.title,
          input.year ?? null,
          'requested',
          'pending',
          input.qualityProfile ?? 'auto',
          timestamp,
          timestamp,
        );
      const item = get(Number(result.lastInsertRowid));
      if (!item) throw new Error('failed to read the created item');
      return item;
    },

    update(id: number, patch: UpdateItemInput) {
      const assignments: string[] = [];
      const values: unknown[] = [];
      for (const key of Object.keys(patch) as (keyof UpdateItemInput)[]) {
        const value = patch[key];
        if (value === undefined) continue;
        assignments.push(`${UPDATE_COLUMNS[key]} = ?`);
        values.push(value);
      }
      if (assignments.length === 0) return get(id);

      assignments.push('updated_at = ?');
      values.push(Date.now(), id);
      db.prepare(`UPDATE items SET ${assignments.join(', ')} WHERE id = ?`).run(
        ...values,
      );
      return get(id);
    },
  };
}
