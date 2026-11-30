import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createAuth } from './auth.js';
import { buildApp } from './app.js';
import { createTmdb } from './tmdb.js';
import { createIndexer } from './indexer.js';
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
const app = buildApp({
  auth,
  db,
  tmdb,
  indexer,
  defaultProfile: config.QUALITY_PROFILE,
  preferH264,
  webDistDir: config.WEB_DIST_DIR,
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
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
