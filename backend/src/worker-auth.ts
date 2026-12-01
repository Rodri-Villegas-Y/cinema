import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Bearer-token guard for the internal worker API (contract L22).
 *
 * The worker is a separate container with no session cookie, so the only
 * credential here is `Authorization: Bearer <token>`. A session cookie is
 * deliberately *not* accepted on these routes: the worker contract must not be
 * reachable from the browser.
 *
 * Both sides are hashed before the comparison, so every rejected request costs
 * the same work and no prefix of the secret leaks through the timing of a
 * length check.
 */

function digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/** The bearer token of a request, or `null` when it is absent/malformed. */
export function bearerToken(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer +(\S+) *$/i.exec(header.trim());
  return match ? match[1] : null;
}

export function createRequireWorkerToken(expected: string) {
  const expectedDigest = digest(expected);
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const provided = bearerToken(req.headers.authorization);
    const ok =
      provided !== null &&
      crypto.timingSafeEqual(digest(provided), expectedDigest);
    if (!ok) await reply.status(401).send({ error: 'unauthorized' });
  };
}
