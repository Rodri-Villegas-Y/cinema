import path from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createAuth } from './auth.js';
import { buildApp } from './app.js';
import { createTmdb } from './tmdb.js';
import { createIndexer } from './indexer.js';
import { createTorrentClient } from './torrent.js';
import { createDownloads, startPoller } from './downloads.js';
import { createAutoRetry } from './auto-retry.js';
import { createImports } from './imports.js';
import { createJellyfin } from './jellyfin.js';
import { createLibrary } from './library.js';
import { createRetention, type PurgeEvent } from './retention.js';
import { createEvents } from './events.js';
import { createSettings } from './settings.js';
import { createStorage } from './storage.js';
import { createCapabilities } from './capabilities.js';
import { createRemoval } from './removal.js';
import { createTorrentCleanup } from './torrent-cleanup.js';
import { createWsHub } from './ws.js';
import { parseLanguages } from './subtitle-jobs.js';
import { resolveWorkerToken } from './worker-token.js';
import { hasBuiltSpa } from './web.js';

// Convenience for local dev (`npm run dev` from backend/): load ../.env if
// present. In Docker, env vars come from compose and there is no .env file,
// so this is a no-op.
function loadEnvFileIfPresent(): void {
  for (const p of ['../.env', '.env']) {
    try {
      process.loadEnvFile(p);
      return;
    } catch {
      /* ignore missing file */
    }
  }
}
loadEnvFileIfPresent();

const config = loadConfig();
const db = openDb(config);
const auth = createAuth(db, config.ADMIN_PASSWORD);
const tmdb = createTmdb({
  baseUrl: config.TMDB_API_BASE_URL,
  apiKey: config.TMDB_API_KEY ?? '',
});
// Without a hardware transcoder HEVC would be software-transcoded, so the
// quality profiles penalize it (see docs/ARCHITECTURE.md, capability tiers).
const preferH264 = !config.HARDWARE_TRANSCODE;
const indexer = createIndexer({
  baseUrl: config.PROWLARR_URL,
  apiKey: config.PROWLARR_API_KEY ?? '',
  profile: config.QUALITY_PROFILE,
  preferH264,
});
const hub = createWsHub();
const library = createLibrary(db, {
  // The download/import/retention code writes through this store; push the
  // change to every open page (L53).
  onChange: ({ itemId, kind }) =>
    hub.broadcast({ type: 'item.changed', itemId, kind }),
});
// T17 (L51): the per-item activity log. Every stage writes one line here and
// the movie page shows them; the same rows are pushed over the WebSocket.
const events = createEvents({ db, broadcast: hub.broadcast });
// T15 (L45): the settings store, the capability service (tier from config +
// a worker-reported whisper device) and the storage service (disk usage +
// minimum-free-space guard).
const settings = createSettings(db);
const capabilities = createCapabilities({
  settings,
  hardwareTranscode: config.HARDWARE_TRANSCODE,
});
const storage = createStorage({
  libraryDir: config.LIBRARY_DIR,
  settings,
  minFreeGbDefault: config.MIN_FREE_GB,
});
// The subtitle worker authenticates with a bearer token and never opens the
// database (contract L22). A generated token is stored in DATA_DIR so a
// restart reuses it; it is never logged and never leaves the process.
const workerToken = resolveWorkerToken(config.WORKER_TOKEN, config.DATA_DIR, {
  owner: { uid: config.PUID, gid: config.PGID },
});
const subtitleLanguages = parseLanguages(config.SUBTITLE_LANGUAGES);
// One client for the whole process: the import service announces new files
// and the playback routes negotiate streams through the same configuration.
const jellyfin = createJellyfin({
  baseUrl: config.JELLYFIN_URL,
  apiKey: config.JELLYFIN_API_KEY ?? '',
});
// Downloads and media live in LIBRARY_DIR (compose mounts the host's
// MEDIA_ROOT at /library), which defaults to DATA_DIR. Keeping torrents/ and
// media/ on one filesystem is what lets the import hardlink instead of copy.
const libraryDir = config.LIBRARY_DIR;
// One qBittorrent client for the whole process: the download orchestrator
// drives it and the retention sweep purges finished torrents through it.
const torrent = createTorrentClient({
  baseUrl: config.QBITTORRENT_URL,
  username: config.QBITTORRENT_USERNAME,
  password: config.QBITTORRENT_PASSWORD,
});
// T15 (L45): manual delete removes media + subtitles + the torrent + the row.
const removal = createRemoval({
  library,
  torrent,
  libraryDir,
  onWarning: (message) => console.warn('removal warning:', message),
});
const downloads = createDownloads({
  library,
  indexer,
  tmdb,
  torrent,
  events,
  savePath: config.QBITTORRENT_DOWNLOAD_PATH,
  downloadDir: path.join(libraryDir, 'torrents'),
  broadcast: hub.broadcast,
  preferH264,
  metadataTimeoutMs: config.TORRENT_METADATA_TIMEOUT_MS,
  stallTimeoutMs: config.TORRENT_STALL_TIMEOUT_MS,
  onError: (error) => {
    console.error('download error:', error);
  },
});
// Torrent retention (T15a): purge the torrent once the media is imported, so
// qBittorrent stops sharing (and the user's IP leaves the swarm). Purging
// removes only the torrent and its `torrents/` name; `media/` keeps the data.
const retention = createRetention({
  library,
  torrent,
  mode: config.TORRENT_AFTER_IMPORT,
  seedRatio: config.TORRENT_SEED_RATIO,
  maxHours: config.TORRENT_SEED_MAX_HOURS,
  dryRun: config.TORRENT_RETENTION_DRY_RUN,
  onPurge: (event) => logPurge(event),
  onWarning: (message) => console.warn('retention warning:', message),
});
// Manual cleanup of what nothing in torrents/ needs any more.
const torrentCleanup = createTorrentCleanup({
  library,
  torrent,
  sessionHashes: () => downloads.sessionHashes(),
  libraryDir,
  savePath: config.QBITTORRENT_DOWNLOAD_PATH,
  storage,
  onWarning: (message) => console.warn('cleanup warning:', message),
});
const imports = createImports({
  library,
  libraryDir,
  events,
  // S8: the swap removes the torrent of the version it replaced.
  torrent,
  // What a switched or stalled download left goes once the item is ready.
  afterReady: (itemId) => torrentCleanup.cleanKept(itemId),
  // Without an API key Jellyfin stays unmanaged: the media library still
  // exists, Jellyfin just finds the files on its own next scan.
  jellyfin: config.JELLYFIN_API_KEY ? jellyfin : undefined,
  onWarning: (message) => console.warn('import warning:', message),
  onError: (error) => console.error('import error:', error),
  owner: { uid: config.PUID, gid: config.PGID },
});
const app = buildApp({
  auth,
  db,
  tmdb,
  indexer,
  defaultProfile: config.QUALITY_PROFILE,
  preferH264,
  downloads,
  // Registered even without an API key: starting a stream then answers 503
  // `unavailable` instead of pretending the route does not exist.
  jellyfin,
  hub,
  workerToken: workerToken,
  libraryDir,
  subtitleLanguages,
  settings,
  storage,
  capabilities,
  removal,
  events,
  torrentCleanup,
  webDistDir: config.WEB_DIST_DIR,
  jellyfinTranscodePath: config.JELLYFIN_TRANSCODE_PATH || undefined,
});

// The pollers are started here, never inside `buildApp`, so tests stay quiet.
let stopPolling: (() => void) | null = null;
let stopUpgradePolling: (() => void) | null = null;
let stopImportPolling: (() => void) | null = null;
let stopRetentionPolling: (() => void) | null = null;
let stopAutoRetryPolling: (() => void) | null = null;
app.addHook('onClose', async () => {
  stopPolling?.();
  stopUpgradePolling?.();
  stopImportPolling?.();
  stopRetentionPolling?.();
  stopAutoRetryPolling?.();
});

/**
 * Stalled auto-retry (odd/tasks/stalled-auto-retry.md): downloads that ended
 * `stalled`, `no-torrent-found` or `failed` are retried by themselves, one
 * interval after they gave up. The sweep only looks at the database every
 * minute; the interval and the cap are the env vars.
 */
const AUTO_RETRY_SWEEP_MS = 60_000;
const autoRetry = createAutoRetry({
  library,
  downloads,
  events,
  storage,
  intervalMs: config.STALLED_RETRY_INTERVAL_MINUTES * 60_000,
  maxAgeMs: config.STALLED_RETRY_MAX_DAYS * 24 * 60 * 60_000,
});

/**
 * The retention sweep runs every minute; a purge is logged as one line with
 * title, ratio, seeding hours and mode. A dry run logs the same line prefixed
 * with `would purge`, and deletes nothing.
 */
const RETENTION_SWEEP_MS = 60_000;

function logPurge(event: PurgeEvent): void {
  const prefix = event.dryRun ? 'would purge' : 'purged torrent:';
  console.log(
    `${prefix} "${event.title}" ratio=${event.ratio.toFixed(2)} ` +
      `seeding=${event.seedingHours.toFixed(1)}h mode=${event.mode}`,
  );
}

/** One startup line describing the retention policy (L29). */
function retentionLabel(): string {
  const mode = config.TORRENT_AFTER_IMPORT;
  const policy =
    mode === 'keep'
      ? 'keep (seed forever)'
      : mode === 'remove'
        ? 'remove (purge when ready)'
        : `ratio (seed until ratio ${config.TORRENT_SEED_RATIO} or ` +
          `${
            config.TORRENT_SEED_MAX_HOURS > 0
              ? `${config.TORRENT_SEED_MAX_HOURS} h`
              : 'no time cap'
          })`;
  return config.TORRENT_RETENTION_DRY_RUN ? `${policy}, dry-run` : policy;
}

if (!hasBuiltSpa(config.WEB_DIST_DIR)) {
  console.log(
    `No built web app at ${config.WEB_DIST_DIR}: serving API only ` +
      '(run `npm run build --workspace web` to serve the UI from here).',
  );
}

app
  .listen({ port: config.APP_PORT, host: '0.0.0.0' })
  .then((addr) => {
    console.log(`Cinema backend listening on ${addr}`);
    stopPolling = startPoller(
      () => downloads.pollDownloads(),
      config.DOWNLOAD_POLL_MS,
      (error) => {
        console.error('download poll failed:', error);
      },
    );
    // S8: the better-version download is polled next to the media one; the
    // item is playable the whole time, so both loops can run side by side.
    stopUpgradePolling = startPoller(
      () => downloads.pollUpgrades(),
      config.DOWNLOAD_POLL_MS,
      (error) => {
        console.error('upgrade poll failed:', error);
      },
    );
    stopImportPolling = startPoller(
      () => imports.pollImports(),
      config.DOWNLOAD_POLL_MS,
      (error) => {
        console.error('import poll failed:', error);
      },
    );
    // A sweep error (qBittorrent down, an unreadable directory) is logged and
    // never fatal: the next tick retries a minute later.
    if (config.STALLED_RETRY_INTERVAL_MINUTES > 0) {
      console.log(
        `Stalled auto-retry: every ${config.STALLED_RETRY_INTERVAL_MINUTES} ` +
          'min, ' +
          (config.STALLED_RETRY_MAX_DAYS > 0
            ? `up to ${config.STALLED_RETRY_MAX_DAYS} days`
            : 'no time cap'),
      );
      stopAutoRetryPolling = startPoller(
        () => autoRetry.sweep(),
        AUTO_RETRY_SWEEP_MS,
        (error) => {
          console.error('auto-retry sweep failed:', error);
        },
      );
    } else {
      console.log('Stalled auto-retry: off');
    }
    console.log(`Torrent retention: ${retentionLabel()}`);
    stopRetentionPolling = startPoller(
      async () => {
        await retention.sweep();
      },
      RETENTION_SWEEP_MS,
      (error) => {
        console.error('retention sweep failed:', error);
      },
    );
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
