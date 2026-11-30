/**
 * Library routes — "is this movie downloadable, and which release?".
 *
 * Nothing here contacts qBittorrent: T7 picks the selected release up and
 * advances the item to `downloading`. The seam is documented in the request
 * handler below.
 */

import { z } from 'zod';
import type { FastifyError, FastifyPluginAsync, FastifyReply } from 'fastify';
import { TmdbError, type Tmdb } from '../tmdb.js';
import {
  IndexerError,
  type Indexer,
  type IndexerCandidate,
} from '../indexer.js';
import {
  QUALITY_PROFILES,
  pickRelease,
  qualityLabel,
  type QualityProfile,
} from '../quality.js';
import {
  MEDIA_STATES,
  SUBTITLE_STATES,
  type LibraryItem,
  type LibraryStore,
} from '../library.js';
import type { RequireAuth } from '../auth-plugin.js';

/** Availability shows a short list: the rest is noise on a TV screen. */
const MAX_CANDIDATES = 20;

export interface LibraryOptions {
  tmdb: Tmdb;
  indexer: Indexer;
  library: LibraryStore;
  requireAuth: RequireAuth;
  defaultProfile?: QualityProfile;
  /** From config: no hardware transcoder → prefer H.264. */
  preferH264?: boolean;
}

const AvailabilityQuery = z.object({
  tmdbId: z.coerce.number().int().positive(),
});

const RequestBody = z.object({
  tmdbId: z.coerce.number().int().positive(),
  qualityProfile: z
    .preprocess(
      (value) => (value === '' || value === null ? undefined : value),
      z.enum(QUALITY_PROFILES).optional(),
    )
    .optional(),
});

/** A query/param/body value the route rejects as unprocessable input. */
class InvalidRequest extends Error {}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new InvalidRequest('invalid request');
  return result.data;
}

/** Public shape of a candidate: everything the detail page can show. */
function candidateDto(candidate: IndexerCandidate) {
  const { release } = candidate;
  return {
    title: candidate.title,
    size: candidate.size,
    seeders: candidate.seeders,
    leechers: candidate.leechers,
    indexer: candidate.indexer,
    downloadUrl: candidate.downloadUrl,
    infoHash: candidate.infoHash,
    score: candidate.score,
    year: release.year ?? null,
    resolution: release.resolution ?? null,
    source: release.source ?? null,
    codec: release.codec ?? null,
    bitDepth: release.bitDepth ?? null,
    audio: release.audio ?? null,
    group: release.group ?? null,
    proper: release.proper,
    repack: release.repack,
    complete: release.complete,
  };
}

/** Item shape sent to the UI (already camelCase from the store). */
function itemDto(item: LibraryItem): LibraryItem {
  return {
    ...item,
    mediaState: MEDIA_STATES.includes(item.mediaState)
      ? item.mediaState
      : 'failed',
    subtitleState: SUBTITLE_STATES.includes(item.subtitleState)
      ? item.subtitleState
      : 'none',
  };
}

export const libraryRoutes: FastifyPluginAsync<LibraryOptions> = async (
  app,
  options,
) => {
  const { requireAuth, tmdb, indexer, library } = options;
  const defaultProfile = options.defaultProfile ?? 'auto';
  const preferH264 = options.preferH264 ?? false;

  app.addHook('preHandler', requireAuth);

  app.setErrorHandler((err: FastifyError, _req, reply: FastifyReply) => {
    if (err instanceof TmdbError) {
      if (err.status === 429) {
        return reply.status(503).send({ error: 'upstream_rate_limited' });
      }
      return reply.status(502).send({ error: 'upstream' });
    }
    if (err instanceof IndexerError) {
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

  /** On-demand check for the detail page. Nothing is persisted. */
  app.get('/availability', async (req) => {
    const { tmdbId } = parse(AvailabilityQuery, req.query);
    const movie = await tmdb.movieDetails(tmdbId);
    const candidates = await indexer.search({
      tmdbId,
      title: movie.title,
    });
    const capped = candidates.slice(0, MAX_CANDIDATES);
    return {
      available: capped.length > 0,
      candidates: capped.map(candidateDto),
    };
  });

  app.get('/items', async () => ({ items: library.list().map(itemDto) }));

  app.post('/request', async (req) => {
    const body = parse(RequestBody, req.body ?? {});
    const profile = body.qualityProfile ?? defaultProfile;

    const movie = await tmdb.movieDetails(body.tmdbId);

    // One item per TMDB id: re-requesting re-runs the search on it.
    const existing = library.findByTmdb(body.tmdbId);
    const item = existing
      ? (library.update(existing.id, {
          mediaState: 'searching',
          qualityProfile: profile,
          error: null,
        }) ?? existing)
      : library.create({
          tmdbId: body.tmdbId,
          title: movie.title,
          year: movie.year,
          qualityProfile: profile,
        });

    let candidates: IndexerCandidate[];
    try {
      candidates = await indexer.search({
        tmdbId: body.tmdbId,
        title: movie.title,
      });
    } catch (err) {
      // Keep the persisted item honest about why it never got a release.
      library.update(item.id, {
        mediaState: 'failed',
        error: 'indexer_unavailable',
      });
      throw err;
    }
    const selected = pickRelease(candidates, profile, { preferH264 });

    if (!selected) {
      const notFound =
        library.update(item.id, {
          mediaState: 'no-torrent-found',
          selectedTitle: null,
          selectedInfoHash: null,
          selectedQuality: null,
        }) ?? item;
      return { item: itemDto(notFound) };
    }

    /*
     * TODO(T7): hand `selected` (downloadUrl / infoHash) to the qBittorrent
     * service, which adds it paused, runs the file-list safety check and moves
     * the item to `downloading` (or `rejected` + the next candidate).
     */
    const updated =
      library.update(item.id, {
        mediaState: 'searching',
        selectedTitle: selected.title,
        selectedInfoHash: selected.infoHash,
        selectedQuality: qualityLabel(selected.release),
        error: null,
      }) ?? item;

    return { item: itemDto(updated), selected: candidateDto(selected) };
  });
};
