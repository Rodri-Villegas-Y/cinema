import { z } from 'zod';
import type { FastifyError, FastifyPluginAsync, FastifyReply } from 'fastify';
import { TmdbError, type Tmdb } from '../tmdb.js';
import type { RequireAuth } from '../auth-plugin.js';

export interface CatalogOptions {
  tmdb: Tmdb;
  requireAuth: RequireAuth;
}

/** Cleared UI filters arrive as an empty string. */
const blank = (value: unknown) => (value === '' ? undefined : value);

/** A 4-digit release year (the TMDB discover window is year-based). */
const Year = z.preprocess(
  blank,
  z.coerce.number().int().min(1000).max(9999).optional(),
);

/** A TMDB person id (cast/director filter, person typeahead hit). */
const PersonId = z.preprocess(blank, z.coerce.number().int().positive().optional());

const MoviesQuery = z
  .object({
    genreId: z.preprocess(blank, z.coerce.number().int().positive().optional()),
    originCountry: z.preprocess(
      blank,
      z
        .string()
        .trim()
        .regex(/^[A-Za-z]{2}$/)
        .transform((code) => code.toUpperCase())
        .optional(),
    ),
    yearFrom: Year,
    yearTo: Year,
    castId: PersonId,
    directorId: PersonId,
    page: z.preprocess(
      (value) => (value === '' || value === undefined ? 1 : value),
      z.coerce.number().int().min(1),
    ),
  })
  // An inverted window matches nothing upstream, so it is a client error.
  .refine(
    (value) =>
      value.yearFrom === undefined ||
      value.yearTo === undefined ||
      value.yearFrom <= value.yearTo,
    { message: 'yearFrom must not be greater than yearTo' },
  );

const SearchQuery = z.object({
  q: z.string().trim().min(1),
});

const MovieParams = z.object({
  tmdbId: z.coerce.number().int().positive(),
});

/** A query/param value the route rejects as unprocessable input. */
class InvalidRequest extends Error {}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new InvalidRequest('invalid request');
  return result.data;
}

/**
 * Catalog routes, all private. TMDB failures are mapped in one scoped error
 * handler so every handler stays a single call into the TMDB service.
 */
export const catalogRoutes: FastifyPluginAsync<CatalogOptions> = async (
  app,
  { tmdb, requireAuth },
) => {
  app.addHook('preHandler', requireAuth);

  app.setErrorHandler((err: FastifyError, _req, reply: FastifyReply) => {
    if (err instanceof TmdbError) {
      if (err.status === 429) {
        return reply.status(503).send({ error: 'upstream_rate_limited' });
      }
      return reply.status(502).send({ error: 'upstream' });
    }
    if (err instanceof InvalidRequest) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    return reply.status(500).send({ error: 'internal' });
  });

  app.get('/home', async () => {
    const [newOnDigital, trending] = await Promise.all([
      tmdb.newOnDigital(),
      tmdb.trending(),
    ]);
    return { newOnDigital: newOnDigital.results, trending: trending.results };
  });

  app.get('/genres', async () => tmdb.genres());

  app.get('/movies', async (req) => {
    const { genreId, originCountry, yearFrom, yearTo, castId, directorId, page } =
      parse(MoviesQuery, req.query);
    return tmdb.discover({
      genreId,
      originCountry,
      yearFrom,
      yearTo,
      castId,
      directorId,
      page,
    });
  });

  app.get('/search', async (req) => {
    const { q } = parse(SearchQuery, req.query);
    return tmdb.search(q);
  });

  /** Person typeahead for the cast/director filters. */
  app.get('/people', async (req) => {
    const { q } = parse(SearchQuery, req.query);
    return { results: await tmdb.searchPeople(q) };
  });

  app.get('/movie/:tmdbId', async (req) => {
    const { tmdbId } = parse(MovieParams, req.params);
    return tmdb.movieDetails(tmdbId);
  });
};
