/**
 * Orphan torrent cleanup routes (S4).
 *
 * - `GET /api/storage/orphans` — preview, read-only.
 * - `POST /api/storage/orphans/clean` — delete the named orphans.
 */

import { z } from 'zod';
import type { FastifyError, FastifyPluginAsync, FastifyReply } from 'fastify';
import {
  CleanupUnavailableError,
  type TorrentCleanup,
} from '../torrent-cleanup.js';
import type { RequireAuth } from '../auth-plugin.js';

export interface StorageCleanupOptions {
  cleanup: TorrentCleanup;
  requireAuth: RequireAuth;
}

const CleanBody = z.object({ names: z.array(z.string().min(1)).min(1) });

export const storageCleanupRoutes: FastifyPluginAsync<
  StorageCleanupOptions
> = async (app, { cleanup, requireAuth }) => {
  app.addHook('preHandler', requireAuth);

  app.setErrorHandler((err: FastifyError, _req, reply: FastifyReply) => {
    if (err instanceof CleanupUnavailableError) {
      return reply.status(503).send({ error: 'unavailable' });
    }
    // Fastify's own body parsing errors (broken JSON, wrong content type).
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    return reply.status(500).send({ error: 'internal' });
  });

  app.get('/orphans', async () => cleanup.preview());

  app.post('/orphans/clean', async (req, reply) => {
    const body = CleanBody.safeParse(req.body);
    if (!body.success) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    return cleanup.clean(body.data.names);
  });
};
