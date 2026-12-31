import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import { SESSION_COOKIE, type Auth } from './auth.js';
import { createRequireAuth } from './auth-plugin.js';
import { catalogRoutes } from './routes/catalog.js';
import { internalRoutes } from './routes/internal.js';
import { libraryRoutes } from './routes/library.js';
import { playbackRoutes } from './routes/playback.js';
import { subtitleRoutes } from './routes/subtitles.js';
import { createLibrary } from './library.js';
import { createSubtitleJobs, parseLanguages } from './subtitle-jobs.js';
import { createPlayback } from './playback.js';
import { createWatched } from './watched.js';
import { createMovieMeta, type MovieMetaStore } from './movie-meta.js';
import { watchedRoutes } from './routes/watched.js';
import { createLists } from './lists.js';
import { listsRoutes } from './routes/lists.js';
import { registerWebApp } from './web.js';
import { createWsHub, type WsHub } from './ws.js';
import { settingsRoutes } from './routes/settings.js';
import { storageCleanupRoutes } from './routes/storage-cleanup.js';
import type { TorrentCleanup } from './torrent-cleanup.js';
import { createRequireWorkerToken } from './worker-auth.js';
import type { Capabilities } from './capabilities.js';
import type { Removal } from './removal.js';
import type { SettingsStore } from './settings.js';
import type { Storage } from './storage.js';
import type { Db } from './db.js';
import type { Downloads } from './downloads.js';
import type { Events } from './events.js';
import type { Indexer } from './indexer.js';
import type { Jellyfin } from './jellyfin.js';
import type { QualityProfile } from './quality.js';
import type { Tmdb } from './tmdb.js';

export interface AppOptions {
  auth: Auth;
  /** Needed for the library routes (persisted items). */
  db?: Db;
  /** Catalog routes are registered only when a TMDB client is given. */
  tmdb?: Tmdb;
  /** Library routes need a TMDB client, an indexer and a database. */
  indexer?: Indexer;
  /** Default quality profile for new requests (config, `auto`). */
  defaultProfile?: QualityProfile;
  /** Download orchestrator: enqueued after a release is selected (T7). */
  downloads?: Downloads;
  /** Jellyfin client: the playback routes exist only when one is given. */
  jellyfin?: Jellyfin;
  /** WebSocket hub; the app creates one when omitted. */
  hub?: WsHub;
  /** No hardware transcoder → the profiles prefer H.264 releases. */
  preferH264?: boolean;
  /**
   * Directory of the built SPA (`web/dist`). When it holds an `index.html`
   * the app serves the UI at `/` with history fallback; otherwise the app is
   * API-only and the UI runs on Vite's dev server.
   */
  webDistDir?: string;
  /** Fast HLS segment dir inside the Jellyfin container (e.g. /transcode). */
  jellyfinTranscodePath?: string;
  /**
   * Shared secret for `/api/internal/*` (contract L22). Present → the worker
   * API is registered. Never logged, never returned to a client.
   */
  workerToken?: string;
  /**
   * Media root (`LIBRARY_DIR`): subtitle track paths must resolve inside it.
   * Subtitle routes exist only when one is given.
   */
  libraryDir?: string;
  /** Target subtitle languages for a claimed job (SUBTITLE_LANGUAGES). */
  subtitleLanguages?: string[];
  /** Settings store (T15); present → /api/settings, /api/storage exist. */
  settings?: SettingsStore;
  /** Storage service (T15); present → the free-space guard + /api/storage. */
  storage?: Storage;
  /** Capability service (T15); present → /api/capabilities + dynamic tier. */
  capabilities?: Capabilities;
  /** Orphan torrent cleanup; present → /api/storage/orphans exists. */
  torrentCleanup?: TorrentCleanup;
  /** Item removal (T15); present → DELETE /api/library/:itemId. */
  removal?: Removal;
  /** Per-item activity log (T17); absent → nothing is recorded (no-op). */
  events?: Events;
  /** Persistent movie metadata cache (T1); default builds one per db. */
  movieMeta?: MovieMetaStore;
}

export function buildApp({
  auth,
  db,
  tmdb,
  indexer,
  defaultProfile,
  downloads,
  jellyfin,
  hub = createWsHub(),
  preferH264,
  webDistDir,
  jellyfinTranscodePath,
  workerToken,
  libraryDir,
  subtitleLanguages,
  settings,
  storage,
  capabilities,
  removal,
  events,
  torrentCleanup,
  movieMeta,
}: AppOptions): FastifyInstance {
  const app = Fastify({ logger: false });

  // One store for the whole process: the item rows, their subtitle tracks and
  // the worker's claim lease all live behind it.
  const library = db
    ? createLibrary(db, {
        // Push every item change to the open pages (L53): they refetch
        // instead of waiting for an F5.
        onChange: ({ itemId, kind }) =>
          hub.broadcast({ type: 'item.changed', itemId, kind }),
      })
    : undefined;

  app.register(cookie);
  app.register(websocket);

  // Public liveness/readiness probe.
  app.get('/api/health', async () => ({
    status: 'ok',
    time: Date.now(),
  }));

  // --- auth ---------------------------------------------------------------
  app.post('/api/auth/login', async (req, reply) => {
    const body = (req.body ?? {}) as { password?: unknown };
    if (typeof body.password !== 'string' || !auth.verify(body.password)) {
      return reply.status(401).send({ error: 'invalid_password' });
    }
    const { token, expiresAt } = auth.createSession();
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      expires: new Date(expiresAt),
    });
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) auth.deleteSession(token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const token = req.cookies[SESSION_COOKIE];
    return {
      authenticated: Boolean(token) && auth.isValidSession(token as string),
    };
  });

  // --- catalog (private: TMDB proxy + cache) -------------------------------
  if (tmdb) {
    app.register(catalogRoutes, {
      prefix: '/api/catalog',
      tmdb,
      requireAuth: createRequireAuth(auth),
    });
  }

  // --- library (private: availability + requests + delete) ---------------
  if (library && indexer && tmdb) {
    app.register(libraryRoutes, {
      prefix: '/api/library',
      tmdb,
      indexer,
      library,
      requireAuth: createRequireAuth(auth),
      defaultProfile,
      preferH264,
      downloads,
      storage,
      capabilities,
      removal,
      settings,
      events,
      lists: db ? createLists(db) : undefined,
    });
  }

  // --- watched (private, S19): local marks keyed by TMDB movie -----------
  if (db) {
    app.register(watchedRoutes, {
      prefix: '/api/library/watched',
      watched: createWatched(db),
      meta: movieMeta ?? createMovieMeta(db),
      tmdb,
      requireAuth: createRequireAuth(auth),
    });
  }

  // --- lists (private, odd/tasks/movie-lists.md): named library segments --
  if (db && library) {
    app.register(listsRoutes, {
      prefix: '/api/lists',
      lists: createLists(db),
      library,
      requireAuth: createRequireAuth(auth),
    });
  }

  // --- settings / storage / capabilities (private, T15) -------------------
  if (settings && storage && capabilities) {
    app.register(settingsRoutes, {
      prefix: '/api',
      settings,
      storage,
      capabilities,
      requireAuth: createRequireAuth(auth),
      defaultQualityProfile: defaultProfile ?? 'auto',
      defaultSubtitleLanguages: subtitleLanguages ?? [],
    });
  }

  // --- orphan torrent cleanup (private) -----------------------------------
  if (torrentCleanup) {
    app.register(storageCleanupRoutes, {
      prefix: '/api/storage',
      cleanup: torrentCleanup,
      requireAuth: createRequireAuth(auth),
    });
  }

  // --- playback (private: PlaybackInfo negotiation + HLS proxy) -----------
  if (library && jellyfin) {
    app.register(playbackRoutes, {
      prefix: '/api/playback',
      playback: createPlayback({
        library,
        jellyfin,
        transcodePath: jellyfinTranscodePath,
        onWarning: (message) => console.warn('playback warning:', message),
      }),
      requireAuth: createRequireAuth(auth),
    });
  }

  // --- internal worker API (bearer token, never a session cookie) ---------
  if (library && workerToken) {
    app.register(internalRoutes, {
      prefix: '/api/internal',
      jobs: createSubtitleJobs({
        library,
        libraryDir: libraryDir ?? '',
        // T15: a saved subtitle-languages setting takes effect at claim time
        // without a restart; the env default applies when nothing is stored.
        languages: settings
          ? () => {
              const stored = settings.get('subtitle_languages');
              const codes = stored !== null ? parseLanguages(stored) : [];
              return codes.length > 0 ? codes : (subtitleLanguages ?? []);
            }
          : (subtitleLanguages ?? []),
        broadcast: hub.broadcast,
        events,
      }),
      requireWorkerToken: createRequireWorkerToken(workerToken),
      jellyfin,
      settings,
    });
  }

  // --- subtitles (private: track list, WebVTT file, offset) ---------------
  if (library && libraryDir) {
    app.register(subtitleRoutes, {
      prefix: '/api/subtitles',
      library,
      libraryDir,
      requireAuth: createRequireAuth(auth),
    });
  }

  // --- authenticated WebSocket channel (download progress events) ---------
  // The `/ws` route streams `item.changed` / `item.event` to open pages.
  // @fastify/websocket documents `(socket, req)`, but its current dispatch
  // can hand this handler `(request, reply)` when the upgrade is not hijacked,
  // so detect the ws socket defensively. Live updates also fall back to
  // polling on the client, so a missed upgrade is never fatal (L53).
  app.get('/ws', { websocket: true }, (socket, req) => {
    const s = socket as { on?: unknown; close?: unknown };
    if (typeof s.on !== 'function') {
      // Not a hijacked upgrade (L54): the plugin hands this handler
      // `(request, reply)`, so `req` is the reply. A plain GET /ws is a 404,
      // never a hanging connection.
      (req as unknown as { code: (c: number) => { send: (b: unknown) => void } })
        .code(404)
        .send({ error: 'not_found' });
      return;
    }
    const headers = (req as { headers?: { cookie?: string } }).headers;
    const cookies = parseCookies(headers?.cookie);
    const token = cookies[SESSION_COOKIE];
    if (!token || !auth.isValidSession(token)) {
      (s as { close: (c: number, r: string) => void }).close(1008, 'unauthorized');
      return;
    }
    hub.add(s as never);
    (s as { on: (e: string, l: () => void) => void }).on('message', () => {});
  });

  // --- built SPA (production) ---------------------------------------------
  if (webDistDir) registerWebApp(app, { distDir: webDistDir });

  return app;
}

/** Minimal cookie-header parser (no dependency). */
export function parseCookies(
  header: string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}
