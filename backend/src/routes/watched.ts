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
import {
  movieMetaFromDetails,
  type MovieMeta,
  type MovieMetaStore,
} from '../movie-meta.js';
import { MAIN_CAST_LIMIT, type Tmdb } from '../tmdb.js';

export interface WatchedRoutesOptions {
  watched: WatchedStore;
  meta: MovieMetaStore;
  /** Absent in API-only tests: cached rows still work, missing ones are omitted. */
  tmdb?: Tmdb;
  requireAuth: RequireAuth;
}

interface OverviewCount {
  name: string;
  count: number;
}

interface OverviewFilm {
  tmdbId: number;
  /** Epoch ms of the mark: the shelf groups films by its month. */
  watchedAt: number;
  title: string;
  year: number | null;
  runtime: number | null;
  genres: string[];
  country: string | null;
  rating: number | null;
  posterPath: string | null;
  directors: string[];
  cast: string[];
}

/** Missing metadata is fetched in small batches to stay inside TMDB's rate limit. */
const META_CONCURRENCY = 4;

function ranked(counts: Map<string, number>): OverviewCount[] {
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function bump(counts: Map<string, number>, name: string): void {
  counts.set(name, (counts.get(name) ?? 0) + 1);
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
  const { watched, meta, tmdb } = options;

  app.addHook('preHandler', options.requireAuth);

  /** Every watched TMDB id: Browse, Library and Detail all read this list. */
  app.get('/', async () => ({ tmdbIds: watched.list() }));

  /**
   * Watched shelf payload (T1/S1-S2-S4): KPIs counted per distinct film plus
   * the films themselves, backed by the persistent `movie_meta` cache.
   */
  app.get('/overview', async () => {
    const marks = watched.entries();
    const byId = new Map<number, MovieMeta>();
    const missing: number[] = [];

    for (const { tmdbId: id } of marks) {
      const cached = meta.get(id);
      if (cached) byId.set(id, cached);
      if (!cached || !meta.isFresh(cached)) missing.push(id);
    }

    if (tmdb && missing.length > 0) {
      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < missing.length) {
          const id = missing[next];
          next += 1;
          try {
            const details = await tmdb.movieDetails(id);
            byId.set(id, meta.put(movieMetaFromDetails(details)));
          } catch {
            // A stale row stays in byId as the fallback; without one the
            // film is omitted from films and from the KPI counts.
          }
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(META_CONCURRENCY, missing.length) },
          () => worker(),
        ),
      );
    }

    const films: OverviewFilm[] = [];
    const genreCounts = new Map<string, number>();
    const directorCounts = new Map<string, number>();
    const actorCounts = new Map<string, number>();

    for (const { tmdbId: id, watchedAt } of marks) {
      const entry = byId.get(id);
      if (!entry) continue;
      const film: OverviewFilm = {
        tmdbId: entry.tmdbId,
        watchedAt,
        title: entry.title,
        year: entry.year,
        runtime: entry.runtime,
        genres: entry.genres,
        country: entry.country,
        rating: entry.rating,
        posterPath: entry.posterPath,
        directors: entry.directors,
        cast: entry.cast.slice(0, MAIN_CAST_LIMIT),
      };
      films.push(film);
      for (const name of new Set(film.genres)) bump(genreCounts, name);
      for (const name of new Set(film.directors)) bump(directorCounts, name);
      for (const name of new Set(film.cast)) bump(actorCounts, name);
    }

    films.sort((a, b) => {
      if (a.year === null && b.year === null) {
        return a.title.localeCompare(b.title);
      }
      if (a.year === null) return 1;
      if (b.year === null) return -1;
      return b.year - a.year || a.title.localeCompare(b.title);
    });

    return {
      total: marks.length,
      withMeta: films.length,
      minutes: films.reduce((sum, film) => sum + (film.runtime ?? 0), 0),
      genres: ranked(genreCounts),
      directors: ranked(directorCounts),
      actors: ranked(actorCounts),
      films,
    };
  });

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
