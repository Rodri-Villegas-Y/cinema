/**
 * Watched routes (S19): the local "I have seen this" mark.
 *
 * Deliberately tiny and independent of the library rows: the mark is keyed by
 * the TMDB movie, so Browse can show it for a movie that was never downloaded
 * and it survives the item being removed (S7).
 */

import { z } from 'zod';
import type { FastifyPluginAsync } from 'fastify';
import type { RequireAuth } from '../auth-plugin.js';
import type { WatchedStore } from '../watched.js';

export interface WatchedRoutesOptions {
  watched: WatchedStore;
  requireAuth: RequireAuth;
}

const MarkBody = z.object({
  tmdbId: z.coerce.number().int().positive(),
});

const TmdbParams = z.object({
  tmdbId: z.coerce.number().int().positive(),
});

export const watchedRoutes: FastifyPluginAsync<WatchedRoutesOptions> = async (
  app,
  options,
) => {
  const { watched } = options;

  app.addHook('preHandler', options.requireAuth);

  /** Every watched TMDB id: Browse, Library and Detail all read this list. */
  app.get('/', async () => ({ tmdbIds: watched.list() }));

  /** Mark a movie watched. Idempotent: a repeat keeps the first timestamp. */
  app.post('/', async (req, reply) => {
    const body = MarkBody.safeParse(req.body ?? {});
    if (!body.success) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    return watched.mark(body.data.tmdbId);
  });

  /** Clear the mark. Idempotent: a movie that was not watched is still `204`. */
  app.delete('/:tmdbId', async (req, reply) => {
    const params = TmdbParams.safeParse(req.params);
    if (!params.success) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    watched.unmark(params.data.tmdbId);
    return reply.status(204).send();
  });
};
