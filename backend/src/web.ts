import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/**
 * Path prefixes owned by the backend itself. They must never be answered with
 * the SPA shell: a wrong API path has to fail as API, not as a web page.
 */
const RESERVED_PREFIXES = ['/api', '/ws'];

export interface WebAppOptions {
  /** Directory holding the built SPA (`index.html` + `assets/`). */
  distDir: string;
}

/** True when the directory holds a build we can actually serve. */
export function hasBuiltSpa(distDir: string): boolean {
  return fs.existsSync(path.join(path.resolve(distDir), 'index.html'));
}

function isReserved(pathname: string): boolean {
  return RESERVED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Serves the built SPA at `/` with history fallback, so client-side routes
 * (e.g. `/movie/603`) work on a page reload. The SPA is only registered when
 * `index.html` exists, so `npm run dev --workspace backend` keeps working
 * without a build and the container never crashes on a missing directory.
 *
 * @returns whether the SPA was registered.
 */
export function registerWebApp(
  app: FastifyInstance,
  { distDir }: WebAppOptions,
): boolean {
  const root = path.resolve(distDir);
  if (!hasBuiltSpa(root)) return false;

  app.register(fastifyStatic, {
    root,
    // The hashed `assets/*` files are immutable, but the HTML shell must never
    // be cached: a TV browser otherwise keeps serving the old index.html (and
    // its old bundle) after a redeploy (L55).
    setHeaders: (reply, filePath) => {
      if (path.basename(filePath) === 'index.html') {
        reply.header('Cache-Control', 'no-store');
      } else if (path.basename(path.dirname(filePath)) === 'assets') {
        reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  });

  app.setNotFoundHandler((req, reply) => {
    const pathname = (req.raw.url ?? req.url ?? '/').split('?')[0];
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (!isRead || isReserved(pathname)) {
      return reply.status(404).send({ error: 'not_found' });
    }
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html')
      .sendFile('index.html');
  });

  return true;
}
