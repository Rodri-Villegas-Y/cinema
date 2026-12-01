import path from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createAuth } from './auth.js';
import { buildApp } from './app.js';
import { createTmdb } from './tmdb.js';
import { createIndexer } from './indexer.js';
import { createTorrentClient } from './torrent.js';
import { createDownloads, startPoller } from './downloads.js';
import { createImports } from './imports.js';
import { createJellyfin } from './jellyfin.js';
import { createLibrary } from './library.js';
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
const library = createLibrary(db);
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
const downloads = createDownloads({
  library,
  indexer,
  torrent: createTorrentClient({
    baseUrl: config.QBITTORRENT_URL,
    username: config.QBITTORRENT_USERNAME,
    password: config.QBITTORRENT_PASSWORD,
  }),
  savePath: config.QBITTORRENT_DOWNLOAD_PATH,
  downloadDir: path.join(libraryDir, 'torrents'),
  broadcast: hub.broadcast,
  preferH264,
  stallTimeoutMs: config.TORRENT_STALL_TIMEOUT_MS,
  onError: (error) => {
    console.error('download error:', error);
  },
});
const imports = createImports({
  library,
  libraryDir,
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
  webDistDir: config.WEB_DIST_DIR,
  jellyfinTranscodePath: config.JELLYFIN_TRANSCODE_PATH || undefined,
});

// The pollers are started here, never inside `buildApp`, so tests stay quiet.
let stopPolling: (() => void) | null = null;
let stopImportPolling: (() => void) | null = null;
app.addHook('onClose', async () => {
  stopPolling?.();
  stopImportPolling?.();
});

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
    stopImportPolling = startPoller(
      () => imports.pollImports(),
      config.DOWNLOAD_POLL_MS,
      (error) => {
        console.error('import poll failed:', error);
      },
    );
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
