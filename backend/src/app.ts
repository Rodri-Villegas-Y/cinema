import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import { SESSION_COOKIE, type Auth } from './auth.js';
import { createRequireAuth } from './auth-plugin.js';
import { catalogRoutes } from './routes/catalog.js';
import { registerWebApp } from './web.js';
import type { Tmdb } from './tmdb.js';

export interface AppOptions {
  auth: Auth;
  /** Catalog routes are registered only when a TMDB client is given. */
  tmdb?: Tmdb;
  /**
   * Directory of the built SPA (`web/dist`). When it holds an `index.html`
   * the app serves the UI at `/` with history fallback; otherwise the app is
   * API-only and the UI runs on Vite's dev server.
   */
  webDistDir?: string;
}

export function buildApp({
  auth,
  tmdb,
  webDistDir,
}: AppOptions): FastifyInstance {
  const app = Fastify({ logger: false });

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

  // --- authenticated WebSocket channel (progress events arrive in T6/T7) ---
  app.get('/ws', { websocket: true }, (socket, req) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (!token || !auth.isValidSession(token)) {
      socket.close(1008, 'unauthorized');
      return;
    }
    // Placeholder: the channel stays open; producers will broadcast to it.
    socket.on('message', () => {});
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
