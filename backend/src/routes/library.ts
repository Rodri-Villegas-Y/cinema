/**
 * Library routes — "is this movie downloadable, and which release?".
 *
 * Only `switchRelease` contacts qBittorrent from a request: T7 picks the
 * selected release up and advances the item to `downloading`. The seam is
 * documented in the request handler below.
 */

import { z } from 'zod';
import type { FastifyError, FastifyPluginAsync, FastifyReply } from 'fastify';
import { TmdbError, type Tmdb } from '../tmdb.js';
import {
  IndexerError,
  autoPickPool,
  pickAutoRelease,
  searchQueryFor,
  type Indexer,
  type IndexerCandidate,
} from '../indexer.js';
import {
  QUALITY_PROFILES,
  isQualityProfile,
  qualityLabel,
  type QualityProfile,
} from '../quality.js';
import {
  buildReleaseOptions,
  findReleaseById,
  previousCandidate,
  withPrevious,
} from '../releases.js';
import {
  MEDIA_STATES,
  SUBTITLE_STATES,
  UPGRADE_STATES,
  previousReleasesOf,
  type LibraryItem,
  type LibraryStore,
} from '../library.js';
import type { RequireAuth } from '../auth-plugin.js';
import {
  savedProgress,
  type Downloads,
  type ItemProgress,
  type ShownProgress,
} from '../downloads.js';
import type { Capabilities } from '../capabilities.js';
import type { Events } from '../events.js';
import { RemovalError, type Removal } from '../removal.js';
import { pickUpgrade, sameInfoHash } from '../upgrade.js';
import type { SettingsStore } from '../settings.js';
import type { ListsStore } from '../lists.js';
import type { Storage } from '../storage.js';

/** Availability shows a short list: the rest is noise on a TV screen. */
const MAX_CANDIDATES = 20;

/** The better-version run of an item as the UI shows it (S8). */
export interface ItemUpgrade {
  state: 'searching' | 'downloading' | 'importing';
  /** Stored quality of the downloading release, e.g. `1080p WEB-DL H.264`. */
  quality: string | null;
  /** The same measurement the media bar uses, while it downloads. */
  progress: ItemProgress | null;
}

export interface LibraryOptions {
  tmdb: Tmdb;
  indexer: Indexer;
  library: LibraryStore;
  requireAuth: RequireAuth;
  defaultProfile?: QualityProfile;
  /** From config: no hardware transcoder → prefer H.264 (startup fallback). */
  preferH264?: boolean;
  /** qBittorrent orchestrator; absent in API-only tests. */
  downloads?: Downloads;
  /** Storage service for the free-space guard (T15). */
  storage?: Storage;
  /** Capability service for the dynamic codec preference (T15). */
  capabilities?: Capabilities;
  /** Item removal (T15); absent in API-only tests. */
  removal?: Removal;
  /** Settings store (T15): the saved quality profile is the request default. */
  settings?: SettingsStore;
  /** Per-item activity log (T17); absent in API-only tests → no events. */
  events?: Events;
  /** User lists (T2): present → GET /items carries each item's list ids. */
  lists?: ListsStore;
}

const AvailabilityQuery = z.object({
  tmdbId: z.coerce.number().int().positive(),
});

const ItemParams = z.object({ itemId: z.coerce.number().int().positive() });

/**
 * S1/T2: the release the user picked, in the advanced-download list or to
 * replace the file of a playable movie. It is the opaque id the listing sent
 * (an info hash), never a magnet or a url. An empty value means "let the
 * backend pick", exactly like omitting it.
 */
const releaseIdSchema = z
  .preprocess(
    (value) => (value === '' || value === null ? undefined : value),
    z.string().trim().min(1).max(80).optional(),
  )
  .optional();

const RequestBody = z.object({
  tmdbId: z.coerce.number().int().positive(),
  qualityProfile: z
    .preprocess(
      (value) => (value === '' || value === null ? undefined : value),
      z.enum(QUALITY_PROFILES).optional(),
    )
    .optional(),
  releaseId: releaseIdSchema,
});

/** S6: add a movie to the library without searching or downloading it. */
const AddBody = z.object({
  tmdbId: z.coerce.number().int().positive(),
});

/**
 * S8/T2: the better-version run. Without a body it searches for a strictly
 * better release; `releaseId` replaces the current file with the release the
 * user chose, even a lower resolution.
 */
const UpgradeBody = z.object({
  releaseId: releaseIdSchema,
});

/**
 * S7: what to delete. A body without these keys (or no body at all) still
 * means "delete everything", so a T15 client keeps its behaviour.
 */
const RemoveBody = z.object({
  deleteVideo: z.boolean().optional(),
  deleteDownloadedSubtitles: z.boolean().optional(),
  deleteAiSubtitles: z.boolean().optional(),
});

/** A movie in one of these states is never restarted by a request. */
const BUSY_STATES: ReadonlySet<string> = new Set([
  'ready',
  'downloading',
  'importing',
]);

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
    // No `downloadUrl`: the indexer's link carries its api key (never sent).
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
function itemDto(
  item: LibraryItem,
  progress: ShownProgress | null = null,
  upgrade: ItemUpgrade | null = null,
): Omit<
  LibraryItem,
  | 'selectedMagnetUrl'
  | 'upgradeMagnetUrl'
  | 'upgradeDownloadPath'
  | 'previousReleases'
> & {
  progress: ShownProgress | null;
  upgrade: ItemUpgrade | null;
} {
  // The stored magnets are Prowlarr proxy urls with the api key in them and
  // `upgradeDownloadPath` is a backend path into the torrent tree: handles the
  // browser never needs (T7/S8).
  const {
    selectedMagnetUrl: _selectedMagnetUrl,
    upgradeMagnetUrl: _upgradeMagnetUrl,
    upgradeDownloadPath: _upgradeDownloadPath,
    previousReleases: _previousReleases,
    ...rest
  } = item;
  return {
    ...rest,
    mediaState: MEDIA_STATES.includes(item.mediaState)
      ? item.mediaState
      : 'failed',
    subtitleState: SUBTITLE_STATES.includes(item.subtitleState)
      ? item.subtitleState
      : 'none',
    progress,
    upgrade,
  };
}

export const libraryRoutes: FastifyPluginAsync<LibraryOptions> = async (
  app,
  options,
) => {
  const { requireAuth, tmdb, indexer, library } = options;
  const defaultProfile = options.defaultProfile ?? 'auto';
  const preferH264 = options.preferH264 ?? false;
  const capabilities = options.capabilities;
  const storage = options.storage;
  const removal = options.removal;
  const settings = options.settings;
  const events = options.events;
  const downloads = options.downloads;
  const lists = options.lists;

  /**
   * The live measurement while the item downloads; otherwise what an earlier
   * run already got, so the bar does not vanish with the peers.
   */
  function progressOf(item: LibraryItem): ShownProgress | null {
    const live =
      item.mediaState === 'downloading'
        ? (downloads?.progressFor(item.id) ?? null)
        : null;
    return live ?? savedProgress(item);
  }

  /**
   * S8: the better-version run in flight. It is a separate state from the
   * media one on purpose: the item stays `ready` (and playable) while the new
   * release downloads, and only swaps its file when it is imported.
   */
  function upgradeOf(item: LibraryItem): ItemUpgrade | null {
    const state = item.upgradeState;
    if (state === null || !UPGRADE_STATES.includes(state)) return null;
    return {
      state,
      quality: item.upgradeQuality,
      progress:
        state === 'downloading'
          ? (downloads?.upgradeProgressFor(item.id) ?? null)
          : null,
    };
  }

  /** One item with everything the UI reads, including its upgrade (S8). */
  function present(item: LibraryItem) {
    return itemDto(item, progressOf(item), upgradeOf(item));
  }

  /**
   * The quality profile the automatic pick uses for one movie: the one stored
   * on its item (a request saves it there), otherwise the saved setting and
   * finally the config default. The advanced-download list recommends by the
   * same rule so its "Recommended" row and Download agree (S1).
   */
  function profileFor(tmdbId: number): QualityProfile {
    const stored = library.findByTmdb(tmdbId)?.qualityProfile;
    if (isQualityProfile(stored)) return stored;
    const saved = settings?.get('quality_profile');
    return isQualityProfile(saved) ? saved : defaultProfile;
  }

  /**
   * S5: items stored before the `poster_path` migration (or requested when
   * TMDB had no poster yet) have none. Filling them on the list is the
   * simplest robust option: no extra job and no TMDB call from a migration,
   * the stored path makes it a one-off, and a TMDB failure only means the card
   * shows its placeholder until the next list.
   */
  async function backfillPoster(item: LibraryItem): Promise<LibraryItem> {
    if (item.posterPath) return item;
    try {
      const movie = await tmdb.movieDetails(item.tmdbId);
      if (!movie.posterPath) return item;
      return library.update(item.id, { posterPath: movie.posterPath }) ?? item;
    } catch {
      // Best effort: the library list must never fail because TMDB is down.
      return item;
    }
  }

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
    if (err instanceof RemovalError) {
      return reply.status(err.status).send({ error: err.code });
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
    const candidates = await indexer.search(
      await searchQueryFor(tmdb, tmdbId, movie),
    );
    // L6: the hint counts what a normal Download could fetch, so it counts the
    // pool the automatic pick walks — the id-found releases when there are
    // any, every release otherwise. A text-only hit never inflates it.
    const pool = autoPickPool(candidates, profileFor(tmdbId), {
      preferH264: capabilities ? capabilities.preferH264() : preferH264,
    });
    const capped = pool.slice(0, MAX_CANDIDATES);
    return {
      available: capped.length > 0,
      candidates: capped.map(candidateDto),
    };
  });

  /**
   * S1: the advanced-download list. Same search as the request flow, but the
   * releases the profile would reject are kept (and flagged) so the user can
   * still choose one — the whole reason the screen exists is "the automatic
   * pick has the wrong audio". Read-only: nothing is persisted and the search
   * is served from the indexer's short cache when the request follows it.
   */
  app.get('/releases', async (req) => {
    const { tmdbId } = parse(AvailabilityQuery, req.query);
    // T2: the picker marks the release a playable movie already has, or the
    // one downloading (S3). Otherwise there is no "current" release: its
    // stored hash is the one a failed attempt used, and that row must stay
    // chooseable.
    const stored = library.findByTmdb(tmdbId);
    const previous = stored ? previousReleasesOf(stored) : [];
    let candidates: IndexerCandidate[] = [];
    try {
      const movie = await tmdb.movieDetails(tmdbId);
      candidates = await indexer.search(
        await searchQueryFor(tmdb, tmdbId, movie),
        { includeRejected: true },
      );
    } catch (err) {
      // Previous releases are offered whatever the indexers answer.
      if (previous.length === 0) throw err;
    }
    const profile = profileFor(tmdbId);
    const releases = buildReleaseOptions(
      candidates,
      profile,
      { preferH264: capabilities ? capabilities.preferH264() : preferH264 },
      stored?.filePath || stored?.mediaState === 'downloading'
        ? stored.selectedInfoHash
        : null,
    );
    return { releases: withPrevious(releases, previous, profile) };
  });

  app.get('/items', async () => {
    // T2: one bulk read; every row carries its list ids so Library, Detail
    // and the tests see the same membership without a second round trip.
    const memberships = lists
      ? lists.memberships()
      : new Map<number, number[]>();
    const items = await Promise.all(library.list().map(backfillPoster));
    return {
      items: items.map((item) => ({
        ...present(item),
        listIds: memberships.get(item.id) ?? [],
      })),
    };
  });

  /**
   * S6: latch a movie into the library without searching or downloading it.
   * The item is created in `not-downloaded`; the Library screen then offers a
   * Download action that goes through the normal request path. Adding a movie
   * that is already there is a no-op (no TMDB or indexer call), and adding an
   * archived movie revives that item so its kept tracks are reused (S7).
   */
  app.post('/items', async (req) => {
    const body = parse(AddBody, req.body ?? {});
    const existing = library.findByTmdb(body.tmdbId);

    if (existing) {
      if (existing.archivedAt === null) {
        return { item: present(existing) };
      }
      const revived =
        library.update(existing.id, { archivedAt: null }) ?? existing;
      events?.add(revived.id, 'request', 'Added to the library again');
      return { item: present(revived) };
    }

    const movie = await tmdb.movieDetails(body.tmdbId);
    const item = library.create({
      tmdbId: body.tmdbId,
      imdbId: movie.imdbId,
      originalLanguage: movie.originalLanguage || null,
      title: movie.title,
      year: movie.year,
      posterPath: movie.posterPath,
      mediaState: 'not-downloaded',
      subtitleState: 'none',
    });
    events?.add(item.id, 'request', 'Added to the library');
    return { item: present(item) };
  });

  /**
   * Fire-and-forget: adding the torrent and checking its file list takes
   * seconds, the HTTP response must not wait for it. Progress arrives over
   * the WebSocket channel while the item advances to `downloading`.
   */
  function start(itemId: number): void {
    void downloads?.startDownload(itemId).catch((error) => {
      console.error(`download start failed for item ${itemId}`, error);
    });
  }

  /** S3: replace the release of a running download with the chosen one. */
  async function switchTo(
    item: LibraryItem,
    chosen: IndexerCandidate,
    qualityProfile: QualityProfile | undefined,
    reply: FastifyReply,
  ) {
    const quality = qualityLabel(chosen.release);
    let result;
    try {
      result = await (downloads as Downloads).switchRelease(item.id, {
        title: chosen.title,
        infoHash: chosen.infoHash as string,
        magnetUrl: chosen.magnetUrl,
        quality,
      });
    } catch {
      events?.add(
        item.id,
        'request',
        'Release not switched: the current download could not be paused',
        'warn',
      );
      return reply.status(502).send({ error: 'torrent_pause_failed' });
    }
    if (result === 'busy') {
      return reply.status(409).send({ error: 'download_busy' });
    }
    if (result === 'switched') {
      if (qualityProfile) library.update(item.id, { qualityProfile });
      events?.add(
        item.id,
        'request',
        `Release switched: ${chosen.title} (${quality})`,
      );
      start(item.id);
    } else {
      events?.add(
        item.id,
        'request',
        result === 'complete'
          ? 'Request ignored: the download already finished'
          : 'Request ignored: nothing to switch',
      );
    }
    const updated = library.get(item.id) ?? item;
    return result === 'switched'
      ? { item: present(updated), selected: candidateDto(chosen) }
      : { item: present(updated) };
  }

  app.post('/request', async (req, reply) => {
    const body = parse(RequestBody, req.body ?? {});
    // T15: the saved profile is the default for a request that omits one.
    const storedProfile = settings?.get('quality_profile');
    const profile = body.qualityProfile
      ?? (isQualityProfile(storedProfile) ? storedProfile : defaultProfile);

    // One item per TMDB id: re-requesting re-runs the search on it.
    const found = library.findByTmdb(body.tmdbId);

    // S7: requesting a movie that left the library brings the item back with
    // its kept subtitle tracks instead of creating a second row.
    const existing =
      found && found.archivedAt !== null
        ? (library.update(found.id, { archivedAt: null }) ?? found)
        : found;

    const ignored = (item: LibraryItem, why: string) => {
      events?.add(item.id, 'request', `Request ignored: ${why}`);
      return { item: present(item) };
    };

    /** S3: another release chosen while this one downloads. */
    const switches = (item: LibraryItem, releaseId: string): boolean =>
      item.mediaState === 'downloading' &&
      downloads !== undefined &&
      !sameInfoHash(releaseId, item.selectedInfoHash);

    // A movie that is already downloading, importing or ready must not be
    // restarted: re-requesting a READY movie used to reset it to `searching`
    // and a failed retry then marked a playable movie `stalled` (L53). Only
    // failed/stalled/rejected/not-found items re-run; a download can be
    // switched to another release.
    if (
      existing &&
      BUSY_STATES.has(existing.mediaState) &&
      !(body.releaseId && switches(existing, body.releaseId))
    ) {
      return ignored(existing, `already ${existing.mediaState}`);
    }

    const back = existing
      ? previousReleasesOf(existing).find((r) =>
          sameInfoHash(r.hash, body.releaseId ?? null),
        )
      : undefined;

    // T15: refuse a new download when the library volume is below the
    // minimum free space (checked before the indexer search and before any
    // upstream call). The event only exists for an item the user already has:
    // a first request never becomes an item at all.
    // Returning to a release that is mostly on disk needs little space.
    const onDisk = back !== undefined && back.fraction >= 0.5;
    if (!onDisk && storage && !(await storage.hasFreeSpace())) {
      if (existing) {
        events?.add(existing.id, 'request', 'Not enough free space', 'warn');
      }
      return reply.status(507).send({ error: 'insufficient_storage' });
    }

    const movie = await tmdb.movieDetails(body.tmdbId);

    // S1: a release chosen by the user. The id is the only thing the client
    // sends — the magnet is resolved here from a fresh (short-cached) indexer
    // search, so a Prowlarr url with its api key never has to leave the
    // backend. An id the indexer no longer knows changes nothing.
    let chosen: IndexerCandidate | null = null;
    if (body.releaseId) {
      let candidates: IndexerCandidate[] = [];
      try {
        candidates = await indexer.search(
          await searchQueryFor(tmdb, body.tmdbId, movie),
          { includeRejected: true },
        );
      } catch (err) {
        if (!back) throw err;
      }
      chosen =
        findReleaseById(candidates, body.releaseId) ??
        (back ? previousCandidate(back) : null);
      if (!chosen) {
        return reply.status(404).send({ error: 'release_not_found' });
      }
    }

    // The awaits above took a while: the download may have completed, or
    // another request may have started one.
    const current = library.findByTmdb(body.tmdbId);
    if (existing && (!current || current.archivedAt !== null)) {
      return reply.status(404).send({ error: 'not_found' });
    }
    if (current && BUSY_STATES.has(current.mediaState)) {
      if (!chosen?.infoHash || !switches(current, chosen.infoHash)) {
        return ignored(current, `already ${current.mediaState}`);
      }
      return switchTo(current, chosen, body.qualityProfile, reply);
    }

    const item = current
      ? (library.update(current.id, {
          imdbId: movie.imdbId,
          originalLanguage: movie.originalLanguage || null,
          posterPath: movie.posterPath,
          mediaState: 'searching',
          qualityProfile: profile,
          // Written with the state: the poller resumes a chosen release that
          // is `searching`, so an old choice must not linger here.
          selectedManual: false,
          error: null,
          // A manual retry starts a fresh automatic-retry window (S7).
          mediaRetryAt: null,
          mediaRetrySince: null,
        }) ?? current)
      : library.create({
          tmdbId: body.tmdbId,
          imdbId: movie.imdbId,
          originalLanguage: movie.originalLanguage || null,
          title: movie.title,
          year: movie.year,
          posterPath: movie.posterPath,
          qualityProfile: profile,
        });

    events?.add(item.id, 'request', current ? 'Requested again' : 'Requested');

    /**
     * Another request took the item over while the indexer was searched: it
     * is downloading, or the user chose a release. A run that only gave up
     * meanwhile does not count.
     */
    const overtaken = (): LibraryItem | null => {
      const now = library.get(item.id);
      if (!now) return null;
      return BUSY_STATES.has(now.mediaState) || now.selectedManual
        ? now
        : null;
    };

    let selected: IndexerCandidate | null = chosen;
    if (!selected) {
      // A chosen release needs no second search: the id resolution above
      // already found it. The automatic path is byte-identical to T6.
      let candidates: IndexerCandidate[];
      try {
        candidates = await indexer.search(
          await searchQueryFor(tmdb, body.tmdbId, movie),
        );
      } catch (err) {
        // Keep the persisted item honest about why it never got a release.
        if (!overtaken()) {
          library.update(item.id, {
            mediaState: 'failed',
            error: 'indexer_unavailable',
          });
        }
        throw err;
      }
      selected = pickAutoRelease(candidates, profile, {
        preferH264: capabilities ? capabilities.preferH264() : preferH264,
      });
      const taken = overtaken();
      if (taken) return ignored(taken, 'another request took over');
    }

    if (!selected) {
      events?.add(item.id, 'request', 'No release found', 'warn');
      const notFound =
        library.update(item.id, {
          mediaState: 'no-torrent-found',
          selectedTitle: null,
          selectedInfoHash: null,
          selectedMagnetUrl: null,
          selectedQuality: null,
        }) ?? item;
      return { item: present(notFound) };
    }

    const quality = qualityLabel(selected.release);
    events?.add(
      item.id,
      'request',
      `Release picked: ${selected.title} (${quality})`,
    );

    const updated =
      library.update(item.id, {
        mediaState: 'searching',
        selectedTitle: selected.title,
        selectedInfoHash: selected.infoHash,
        selectedMagnetUrl: selected.magnetUrl,
        selectedQuality: quality,
        // A release the user chose is never swapped for another one.
        selectedManual: chosen !== null,
        error: null,
      }) ?? item;

    start(updated.id);

    return { item: present(updated), selected: candidateDto(selected) };
  });

  /**
   * The items whose upgrade search is running. `upgrade_state` is only written
   * once a better release is picked (L14), so without it two concurrent
   * requests both search and start competing upgrades. It is taken before the
   * first `await` (one handler at a time, better-sqlite3 is synchronous, so
   * check-and-add is atomic) and released whatever the outcome.
   */
  const upgrading = new Set<number>();

  function claimedUpgrade(
    work: (req: FastifyReply['request'], reply: FastifyReply) => Promise<unknown>,
  ) {
    return async (req: FastifyReply['request'], reply: FastifyReply) => {
      const { itemId } = parse(ItemParams, req.params);
      const item = library.get(itemId);
      if (!item) return reply.status(404).send({ error: 'not_found' });
      if (upgrading.has(itemId)) {
        return {
          upgraded: false,
          reason: 'upgrade_in_progress',
          item: present(item),
        };
      }
      upgrading.add(itemId);
      try {
        return await work(req, reply);
      } finally {
        upgrading.delete(itemId);
      }
    };
  }

  /**
   * S8: "Look for a better version" — the replacement for "Download again",
   * which did nothing on a movie that is already `ready` (L53).
   *
   * It searches the indexer, keeps only the releases that are strictly better
   * than the one on disk (see `isBetterRelease`: resolution first, then the
   * profile's own source/codec order) and starts the best of them. A search
   * that finds nothing better is not an error and changes nothing: it answers
   * `{ upgraded: false, reason: 'no_better_release' }`.
   *
   * The current file stays playable for the whole download; `imports.ts`
   * replaces it only once the new video is in place. The media state is never
   * touched here, so request-ignoring on `ready` keeps working unchanged.
   *
   * S1 (T2): with `{ releaseId }` the user chose the release in the picker, so
   * the strictly-better filter is skipped and their choice is downloaded
   * instead — a lower resolution is allowed on purpose (the 720p that carries
   * the original audio). Everything else is the same run: the same claim, the
   * free-space guard, the same swap and the same failure handling. An id the
   * indexer no longer knows answers `404 release_not_found`, and the release
   * the file already came from answers `409 already_current`; both change
   * nothing.
   */
  app.post('/:itemId/upgrade', claimedUpgrade(async (req, reply) => {
    const { itemId } = parse(ItemParams, req.params);
    const body = parse(UpgradeBody, req.body ?? {});
    const item = library.get(itemId);
    // An archived item left the library: nothing would ever poll its upgrade.
    if (!item || item.archivedAt !== null) {
      return reply.status(404).send({ error: 'not_found' });
    }
    if (!downloads) return reply.status(503).send({ error: 'unavailable' });

    if (item.upgradeState !== null) {
      return {
        upgraded: false,
        reason: 'upgrade_in_progress',
        item: present(item),
      };
    }
    if (item.mediaState !== 'ready' || !item.filePath) {
      return reply.status(409).send({ error: 'not_ready' });
    }

    // A new version needs the same free space the first download needed.
    if (storage && !(await storage.hasFreeSpace())) {
      return reply.status(507).send({ error: 'insufficient_storage' });
    }

    const profile = isQualityProfile(item.qualityProfile)
      ? item.qualityProfile
      : defaultProfile;
    const options = {
      preferH264: capabilities ? capabilities.preferH264() : preferH264,
    };
    const movie = await tmdb.movieDetails(item.tmdbId);

    // T2: the user chose the release, so the strictly-better rule does not
    // apply: replacing a 1080p file with the 720p that carries the original
    // audio is exactly the point. The id is resolved here — the browser never
    // sends a magnet — from the same search the picker listed, rejected
    // releases included.
    let selected: IndexerCandidate | null;
    let chosenByUser = false;
    if (body.releaseId) {
      const candidates = await indexer.search(
        await searchQueryFor(tmdb, item.tmdbId, movie),
        { includeRejected: true },
      );
      selected = findReleaseById(candidates, body.releaseId);
      if (!selected) {
        return reply.status(404).send({ error: 'release_not_found' });
      }
      // The file on disk already came from this torrent: nothing to replace.
      if (sameInfoHash(selected.infoHash, item.selectedInfoHash)) {
        return reply.status(409).send({ error: 'already_current' });
      }
      chosenByUser = true;
    } else {
      const candidates = await indexer.search(
        await searchQueryFor(tmdb, item.tmdbId, movie),
      );
      selected = pickUpgrade(candidates, item, profile, options);
    }

    if (!selected) {
      events?.add(itemId, 'download', 'No better version found', 'warn');
      return {
        upgraded: false,
        reason: 'no_better_release',
        item: present(item),
      };
    }

    const quality = qualityLabel(selected.release);
    const updated =
      library.update(itemId, {
        upgradeState: 'searching',
        upgradeTitle: selected.title,
        upgradeInfoHash: selected.infoHash,
        upgradeMagnetUrl: selected.magnetUrl,
        upgradeQuality: quality,
        upgradeDownloadPath: null,
        upgradeManual: chosenByUser,
      }) ?? item;
    events?.add(
      itemId,
      'download',
      chosenByUser
        ? `Chosen version: ${selected.title} (${quality})`
        : `Better version found: ${selected.title} (${quality})`,
    );

    // Fire-and-forget, exactly like a first download: adding the torrent and
    // reading its file list takes seconds and the response must not wait.
    void downloads.startUpgrade(itemId).catch((error) => {
      console.error(`upgrade start failed for item ${itemId}`, error);
    });

    return {
      upgraded: true,
      item: present(updated),
      selected: candidateDto(selected),
    };
  }));

  /** The activity log of one item (T17), oldest → newest. */
  app.get('/:itemId/events', async (req, reply) => {
    const { itemId } = parse(ItemParams, req.params);
    if (!events) return reply.status(503).send({ error: 'unavailable' });
    if (!library.get(itemId)) {
      return reply.status(404).send({ error: 'not_found' });
    }
    return {
      events: events.list(itemId).map(({ id, at, stage, level, message }) => ({
        id,
        at,
        stage,
        level,
        message,
      })),
    };
  });

  /** T15 + S7: remove the item, choosing what is deleted and what is kept. */
  app.delete('/:itemId', async (req, reply) => {
    const { itemId } = parse(ItemParams, req.params);
    if (!removal) return reply.status(503).send({ error: 'unavailable' });
    const selection = parse(RemoveBody, req.body ?? {});
    const result = await removal.remove(itemId, selection);
    if (!result.archived) {
      // The row is gone: nothing left to read back (T15 behaviour).
      return reply.status(204).send();
    }
    const kept = result.keptTrackIds.length;
    events?.add(
      itemId,
      'request',
      result.deletedVideo
        ? `Removed from the library — video deleted, ${kept} subtitle track(s) kept`
        : `Removed from the library — ${kept} subtitle track(s) kept`,
    );
    const item = library.get(itemId);
    return { item: item ? present(item) : null, removal: result };
  });

  /**
   * S7: what the remove dialog can offer — the video size and the subtitle
   * tracks split into the two groups the user chooses between. Paths never
   * leave the backend.
   */
  app.get('/:itemId/removal', async (req, reply) => {
    const { itemId } = parse(ItemParams, req.params);
    if (!removal) return reply.status(503).send({ error: 'unavailable' });
    return { preview: removal.preview(itemId) };
  });
};
