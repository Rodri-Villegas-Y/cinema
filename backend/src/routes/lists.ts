/**
 * Lists routes (odd/tasks/movie-lists.md, T2/S1-S3): the named segments of
 * the library. CRUD plus a per-movie membership toggle. Nothing here deletes
 * movies: deleting a list only drops memberships (S5).
 */

import { z } from 'zod';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { RequireAuth } from '../auth-plugin.js';
import { ListsError, type ListsStore, type ListEntry } from '../lists.js';
import type { LibraryStore } from '../library.js';

export interface ListsRoutesOptions {
  lists: ListsStore;
  library: LibraryStore;
  requireAuth: RequireAuth;
}

const NameBody = z.object({
  name: z.string().trim().min(1).max(100),
});

const ListParams = z.object({
  listId: z.coerce.number().int().positive(),
});

const MemberParams = z.object({
  listId: z.coerce.number().int().positive(),
  itemId: z.coerce.number().int().positive(),
});

export const listsRoutes: FastifyPluginAsync<ListsRoutesOptions> = async (
  app,
  options,
) => {
  const { lists, library, requireAuth } = options;

  app.addHook('preHandler', requireAuth);

  /** Map the store's failure codes; anything else is a 500 via the app. */
  function sendListsError(reply: FastifyReply, err: unknown) {
    if (err instanceof ListsError) {
      const status = err.code === 'unknown_list' ? 404 : 409;
      return reply.status(status).send({ error: err.code });
    }
    throw err;
  }

  /** Every list, oldest first: the Settings manager and the cards read it. */
  app.get('/', async () => ({ lists: lists.list() }));

  app.post('/', async (req, reply) => {
    const body = NameBody.safeParse(req.body ?? {});
    if (!body.success) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    try {
      const list: ListEntry = lists.create(body.data.name);
      return reply.send({ list });
    } catch (err) {
      return sendListsError(reply, err);
    }
  });

  app.patch('/:listId', async (req, reply) => {
    const params = ListParams.safeParse(req.params);
    const body = NameBody.safeParse(req.body ?? {});
    if (!params.success || !body.success) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    try {
      const list = lists.rename(params.data.listId, body.data.name);
      return reply.send({ list });
    } catch (err) {
      return sendListsError(reply, err);
    }
  });

  app.delete('/:listId', async (req, reply) => {
    const params = ListParams.safeParse(req.params);
    if (!params.success) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    try {
      lists.remove(params.data.listId);
      return reply.status(204).send();
    } catch (err) {
      return sendListsError(reply, err);
    }
  });

  /** Idempotent: adding a movie twice still leaves one stored membership. */
  app.put('/:listId/items/:itemId', async (req, reply) => {
    const params = MemberParams.safeParse(req.params);
    if (!params.success) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    const { listId, itemId } = params.data;
    if (!library.get(itemId)) {
      return reply.status(404).send({ error: 'unknown_item' });
    }
    try {
      lists.addToList(listId, itemId);
      return reply.status(204).send();
    } catch (err) {
      return sendListsError(reply, err);
    }
  });

  /** Idempotent: removing a membership that is not there is still `204`. */
  app.delete('/:listId/items/:itemId', async (req, reply) => {
    const params = MemberParams.safeParse(req.params);
    if (!params.success) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    try {
      lists.removeFromList(params.data.listId, params.data.itemId);
      return reply.status(204).send();
    } catch (err) {
      return sendListsError(reply, err);
    }
  });
};
