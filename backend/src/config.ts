import { z } from 'zod';

/** Env booleans are strings (`true`, `1`, `yes`…), not JSON booleans. */
const booleanFromEnv = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(lower)) return true;
    if (['', '0', 'false', 'no', 'off'].includes(lower)) return false;
  }
  return value;
}, z.boolean().default(false));

const EnvSchema = z.object({
  APP_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  ADMIN_PASSWORD: z
    .string()
    .min(1, 'ADMIN_PASSWORD is required (set it in .env)'),
  /** Configuration + database only (never media): `./data` by default. */
  DATA_DIR: z.string().min(1).default('./data'),
  /**
   * Torrents and imported media. Defaults to `DATA_DIR` so a single-tree
   * install keeps working; compose mounts the host's `MEDIA_ROOT` here
   * (`/library`) so media can live on a different disk while the database
   * and service configs stay in `DATA_ROOT`.
   */
  LIBRARY_DIR: z.string().min(1).optional(),
  /**
   * Built SPA directory. Resolved from the process cwd, which is `backend/`
   * for both `npm run dev` and `node dist/index.js`, so the default points at
   * the repository's `web/dist`. Can be absolute (e.g. `/app/web/dist` in a
   * container).
   */
  WEB_DIST_DIR: z.string().min(1).default('../web/dist'),
  TMDB_API_KEY: z.string().optional(),
  TMDB_API_BASE_URL: z.string().url().default('https://api.themoviedb.org/3'),
  SUBTITLE_LANGUAGES: z.string().default('es'),
  /**
   * Shared secret for the internal worker API (contract L22). Empty → the
   * backend generates one once in `DATA_DIR/worker.token` (mode 600) and the
   * worker reads the same file.
   */
  WORKER_TOKEN: z.string().optional(),
  /** uid/gid the subtitle worker runs as (owner of DATA_DIR/worker.token). */
  PUID: z.coerce.number().int().min(0).default(1000),
  PGID: z.coerce.number().int().min(0).default(1000),
  JELLYFIN_URL: z.string().url().default('http://jellyfin:8096'),
  JELLYFIN_API_KEY: z.string().optional(),
  /**
   * HLS segment dir inside the Jellyfin container. Must be fast local
   * storage (a Docker volume), never a Windows/macOS bind mount. Empty =
   * leave Jellyfin's encoding settings untouched.
   */
  JELLYFIN_TRANSCODE_PATH: z.string().default('/transcode'),
  QBITTORRENT_URL: z.string().url().default('http://qbittorrent:8080'),
  QBITTORRENT_USERNAME: z.string().default('admin'),
  QBITTORRENT_PASSWORD: z.string().optional(),
  /** qBittorrent's own download directory inside its container. */
  QBITTORRENT_DOWNLOAD_PATH: z.string().min(1).default('/downloads'),
  /** Download progress poll interval (T7); 5 s is plenty for a TV UI. */
  DOWNLOAD_POLL_MS: z.coerce.number().int().min(250).default(5000),
  /** No progress / no metadata within this window → try the next candidate. */
  /**
   * How long to wait for a magnet's metadata before trying the next
   * candidate. Small swarms need minutes over DHT.
   */
  TORRENT_METADATA_TIMEOUT_MS: z.coerce.number().int().min(1000).default(180000),
  TORRENT_STALL_TIMEOUT_MS: z.coerce.number().int().min(1000).default(600000),
  /**
   * Automatic retry of downloads that ended `stalled`, `no-torrent-found` or
   * `failed` (no seeds, seeder offline, qBittorrent down): every N minutes
   * the backend tries them again, like a torrent client that keeps a dead
   * torrent until a seeder appears. 0 turns the feature off.
   */
  STALLED_RETRY_INTERVAL_MINUTES: z.coerce.number().int().min(0).default(60),
  /**
   * Give up retrying after this many days (counted from the first scheduled
   * retry); the item then waits for a manual retry. 0 = never give up.
   */
  STALLED_RETRY_MAX_DAYS: z.coerce.number().int().min(0).default(7),
  /**
   * What happens to a torrent once its item is `ready` (T15a, L29):
   * `keep` seeds forever, `ratio` seeds until the ratio or the time cap is
   * reached, `remove` purges as soon as the media is imported. Purging
   * deletes only the torrent and its `torrents/` name — the hardlinked (or
   * copied) `media/` file keeps the data and frees no disk space.
   */
  TORRENT_AFTER_IMPORT: z.enum(['keep', 'ratio', 'remove']).default('ratio'),
  /** Seed until uploaded/downloaded reaches this ratio (0 = no ratio cap). */
  TORRENT_SEED_RATIO: z.coerce.number().min(0).default(1),
  /**
   * Seed at most this long. 0 = no time cap. The cap matters because a swarm
   * with no leechers never reaches the ratio.
   */
  TORRENT_SEED_MAX_HOURS: z.coerce.number().min(0).default(48),
  /** `true` = run every check and log what would be purged, delete nothing. */
  TORRENT_RETENTION_DRY_RUN: booleanFromEnv,
  PROWLARR_URL: z.string().url().default('http://prowlarr:9696'),
  PROWLARR_API_KEY: z.string().optional(),
  /**
   * Default quality profile for a new request (T6). `auto` = 1080p WEB-DL,
   * H.264-friendly, size-capped.
   */
  QUALITY_PROFILE: z.enum(['auto', 'max', 'minimal', 'manual']).default('auto'),
  /**
   * `true` when Jellyfin has a hardware transcoder (NVENC/QSV/VAAPI). When
   * false (the safe CPU-only default) HEVC releases are de-prioritized
   * because they would need a software transcode.
   */
  HARDWARE_TRANSCODE: booleanFromEnv,
  /**
   * Minimum free space (GiB) on the library volume; a new download is refused
   * below it (T15). Overridable in the settings UI.
   */
  MIN_FREE_GB: z.coerce.number().min(0).default(20),
});

type ParsedConfig = z.infer<typeof EnvSchema>;

/**
 * `LIBRARY_DIR` falls back to `DATA_DIR`: a single-tree install (the
 * pre-split default) keeps working without any extra configuration.
 */
export type Config = ParsedConfig & { LIBRARY_DIR: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return {
    ...parsed.data,
    LIBRARY_DIR: parsed.data.LIBRARY_DIR ?? parsed.data.DATA_DIR,
  };
}
