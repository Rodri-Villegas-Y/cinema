import type { FastifyReply, FastifyRequest } from 'fastify';
import { SESSION_COOKIE, type Auth } from './auth.js';

/** Guard signature accepted by Fastify's preHandler hook. */
export type RequireAuth = (
  req: FastifyRequest,
  reply: FastifyReply,
) => Promise<void>;

/** preHandler that rejects requests without a valid session cookie. */
export function createRequireAuth(auth: Auth): RequireAuth {
  return async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!token || !auth.isValidSession(token)) {
      await reply.status(401).send({ error: 'unauthorized' });
    }
  };
}
