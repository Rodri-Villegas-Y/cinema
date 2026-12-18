/**
 * Playback routes — start a playback session and proxy Jellyfin's HLS.
 *
 * The browser only ever sees same-origin `/api/playback/...` URLs: the
 * Jellyfin host and its API key stay on the server, which also removes any
 * CORS question (see docs/ARCHITECTURE.md, "Playback service").
 */

import { Readable } from 'node:stream';
import { z } from 'zod';
import type {
  FastifyError,
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import { JellyfinError, JellyfinUnavailableError } from '../jellyfin.js';
import { PlaybackError, type Playback } from '../playback.js';
import type { RequireAuth } from '../auth-plugin.js';

export interface PlaybackRouteOptions {
  playback: Playback;
  requireAuth: RequireAuth;
}

/** What the player knows about itself; every flag defaults to supported. */
const StartBody = z.object({
  capabilities: z
    .object({
      hevc: z.boolean().optional(),
      ac3: z.boolean().optional(),
    })
    .optional(),
  /**
   * S2: Jellyfin audio stream index of the track to play. Absent (or `null`)
   * keeps the default negotiation; anything that is not a non-negative integer
   * is `invalid_request` before Jellyfin is called.
   */
  audioStreamIndex: z.number().int().min(0).nullish(),
  forceHls: z.boolean().optional(),
});

const ItemParams = z.object({ itemId: z.coerce.number().int().positive() });

/** A param/body value the route rejects as unprocessable input. */
class InvalidRequest extends Error {}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new InvalidRequest('invalid request');
  return result.data;
}

/**
 * Raw query of the request URL, verbatim: a Jellyfin session carries
 * parameters that must survive the hop byte for byte.
 */
function rawQuery(rawUrl: string): string {
  const cut = rawUrl.indexOf('?');
  return cut === -1 ? '' : rawUrl.slice(cut + 1);
}

export const playbackRoutes: FastifyPluginAsync<PlaybackRouteOptions> = async (
  app,
  options,
) => {
  const { playback, requireAuth } = options;

  app.addHook('preHandler', requireAuth);

  app.setErrorHandler((err: FastifyError, _req, reply: FastifyReply) => {
    if (err instanceof JellyfinUnavailableError) {
      return reply.status(503).send({ error: 'unavailable' });
    }
    if (err instanceof PlaybackError) {
      const error =
        err.status === 404
          ? 'not_found'
          : err.status === 400
            ? 'invalid_request'
            : 'upstream';
      return reply.status(err.status).send({ error });
    }
    // A PlaybackInfo/Jellyfin failure: never echo the key or the host.
    if (err instanceof JellyfinError) {
      return reply.status(502).send({ error: 'upstream' });
    }
    if (err instanceof InvalidRequest) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    return reply.status(500).send({ error: 'internal' });
  });

  app.post('/:itemId/start', async (req) => {
    const { itemId } = parse(ItemParams, req.params);
    const body = parse(StartBody, req.body ?? {});
    return playback.getStream(
      itemId,
      body.capabilities ?? {},
      body.audioStreamIndex ?? undefined,
      body.forceHls,
    );
  });

  /** Shared by `/stream?...` and `/stream/<child>?...`. */
  async function sendStream(req: FastifyRequest, reply: FastifyReply) {
    const params = req.params as { itemId?: string; '*'?: string };
    const { itemId } = parse(ItemParams, params);
    const result = await playback.proxy(
      itemId,
      params['*'] ?? '',
      rawQuery(req.url),
    );

    for (const [name, value] of Object.entries(result.headers)) {
      reply.header(name, value);
    }
    if (result.body === null || typeof result.body === 'string') {
      return reply.status(result.status).send(result.body);
    }
    return reply.status(result.status).send(Readable.fromWeb(result.body));
  }

  app.get('/:itemId/stream', sendStream);
  app.get('/:itemId/stream/*', sendStream);

  /**
   * The original file of a `direct` delivery (T9d): HTTP Range in, HTTP Range
   * out, body streamed untouched. This is what makes `video.currentTime` the
   * file's own time, so the subtitle timeline needs no correction at all.
   *
   * A TV seeks constantly, and every seek abandons the previous request, so a
   * disconnected client aborts the Jellyfin fetch instead of leaving it
   * downloading a film nobody is watching.
   */
  async function sendFile(req: FastifyRequest, reply: FastifyReply) {
    const { itemId } = parse(ItemParams, req.params);
    const controller = new AbortController();
    // `close` on the response fires for a finished answer too; only an answer
    // that never finished means the client went away.
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) controller.abort();
    });

    const range = req.headers.range;
    const result = await playback.openFile(
      itemId,
      typeof range === 'string' ? range : undefined,
      controller.signal,
    );

    for (const [name, value] of Object.entries(result.headers)) {
      reply.header(name, value);
    }
    // HEAD answers with the same status and headers, and no body.
    const head = req.method === 'HEAD';
    if (typeof result.body === 'string') {
      return reply.status(result.status).send(head ? undefined : result.body);
    }
    if (head || result.body === null) {
      if (result.body !== null) {
        await result.body.cancel().catch(() => undefined);
      }
      return reply.status(result.status).send();
    }
    return reply.status(result.status).send(Readable.fromWeb(result.body));
  }

  app.get('/:itemId/file', { exposeHeadRoute: false }, sendFile);
  app.head('/:itemId/file', sendFile);
};
