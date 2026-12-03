/**
 * Indexer service — a Prowlarr client that turns raw indexer results into
 * ranked, downloadable candidates.
 *
 * Prowlarr aggregates every configured indexer behind one Torznab-ish API, so
 * Cinema never talks to an indexer directly. Only torrent results are kept
 * (qBittorrent downloads them, T7), always-rejected releases are dropped and
 * the rest is ranked with the quality profiles.
 */

import { parseRelease, type ParsedRelease } from './release.js';
import {
  rejectionReason,
  score,
  type QualityOptions,
  type QualityProfile,
  type ScoreableRelease,
} from './quality.js';

const DEFAULT_CACHE_TTL_MS = 2 * 60 * 1000;
const DEFAULT_LIMIT = 20;
/** 2000 = Movies in the newznab/torznab category tree. */
const MOVIE_CATEGORY = 2000;

export interface IndexerCandidate extends ScoreableRelease {
  title: string;
  leechers: number;
  protocol: string;
  downloadUrl: string | null;
  /**
   * The indexer's magnet url. Prowlarr proxies it (`/1/download?...`), so it
   * is usually an HTTP url that redirects to the real magnet — which is the
   * only source that still carries the swarm's trackers (T7 resolves it).
   */
  magnetUrl: string | null;
  infoHash: string | null;
  indexer: string | null;
  release: ParsedRelease;
  /** Quality score for the indexer's configured profile. */
  score: number;
  /**
   * Why the always-reject rules drop this release, or `null` when they keep
   * it. Only `includeRejected` searches return a candidate with a reason; the
   * request flow never sees those releases at all (S1).
   */
  rejectedReason: string | null;
}

export interface IndexerQuery {
  tmdbId?: number;
  imdbId?: string;
  title: string;
  /**
   * Release year of the requested movie. Titles collide across sequels and
   * remakes (`Blade Runner` 1982 / 2049), so releases whose parsed year is
   * more than one year apart are dropped.
   */
  year?: number;
}

export interface Indexer {
  search(
    query: IndexerQuery,
    options?: IndexerSearchOptions,
  ): Promise<IndexerCandidate[]>;
}

export interface IndexerSearchOptions {
  /**
   * Also return the releases the always-reject rules drop, flagged with
   * `rejectedReason` and a `-Infinity` score (sorted last). The release
   * picker shows them so the user can still choose one (S1); the automatic
   * pick and the download fallback chain never pass this flag.
   */
  includeRejected?: boolean;
}

export type IndexerFetch = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<Response>;

export interface IndexerOptions {
  baseUrl: string;
  apiKey: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: IndexerFetch;
  profile?: QualityProfile;
  preferH264?: boolean;
  cacheTtlMs?: number;
  /** Injectable clock for cache-expiry tests. */
  now?: () => number;
  /** Maximum candidates returned (availability UI shows a capped list). */
  limit?: number;
}

/** Upstream failure; `status` is Prowlarr's HTTP status (0 = network error). */
export class IndexerError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'IndexerError';
    this.status = status;
  }
}

interface RawRelease {
  title?: unknown;
  size?: unknown;
  seeders?: unknown;
  leechers?: unknown;
  protocol?: unknown;
  downloadUrl?: unknown;
  magnetUrl?: unknown;
  infoHash?: unknown;
  imdbId?: unknown;
  tmdbId?: unknown;
  indexer?: unknown;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** `0083658`, ` tt0083658 ` and `TT0083658` are the same IMDb id. */
export function normalizeImdbId(
  value: string | null | undefined,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  return /^\d+$/.test(trimmed) ? `tt${trimmed}` : trimmed;
}

/**
 * Does this release really describe the requested movie?
 *
 * Prowlarr returns the ids of the movie a release belongs to, so a mismatch
 * is authoritative. Only non-zero ids are a claim: plenty of indexers send
 * `0`/`null`. The year is the fallback signal for indexers that send no ids
 * at all; release/premiere dates disagree upstream by a year, so ±1 passes.
 */
function matchesRequest(
  raw: RawRelease,
  release: ParsedRelease,
  query: IndexerQuery,
): boolean {
  const releaseTmdb = asNumber(raw.tmdbId);
  if (releaseTmdb !== 0 && query.tmdbId && releaseTmdb !== query.tmdbId) {
    return false;
  }
  const releaseImdb = normalizeImdbId(asText(raw.imdbId));
  const queryImdb = normalizeImdbId(query.imdbId);
  if (releaseImdb && queryImdb && releaseImdb !== queryImdb) return false;
  if (
    release.year !== undefined &&
    typeof query.year === 'number' &&
    Number.isFinite(query.year) &&
    Math.abs(release.year - query.year) > 1
  ) {
    return false;
  }
  return true;
}

/** Descending score order that stays sane with `-Infinity` (rejected). */
function compareScores(a: number, b: number): number {
  const left = Number.isFinite(a) ? a : Number.NEGATIVE_INFINITY;
  const right = Number.isFinite(b) ? b : Number.NEGATIVE_INFINITY;
  if (left === right) return 0;
  return left > right ? -1 : 1;
}

/** Search terms are plain words: strip punctuation indexers choke on. */
export function sanitizeTitle(title: string): string {
  return title
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function createIndexer(options: IndexerOptions): Indexer {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const apiKey = options.apiKey;
  const profile: QualityProfile = options.profile ?? 'auto';
  const qualityOptions: QualityOptions = {
    preferH264: options.preferH264 ?? false,
  };
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const limit = options.limit ?? DEFAULT_LIMIT;
  const now = options.now ?? Date.now;
  const doFetch: IndexerFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));

  const cache = new Map<
    string,
    { expiresAt: number; value: IndexerCandidate[] }
  >();

  async function rawSearch(term: string): Promise<RawRelease[]> {
    const url = new URL(`${baseUrl}/api/v1/search`);
    url.searchParams.set('query', term);
    url.searchParams.set('type', 'search');
    url.searchParams.append('categories', String(MOVIE_CATEGORY));

    let res: Response;
    try {
      res = await doFetch(url.toString(), {
        headers: { 'X-Api-Key': apiKey },
      });
    } catch {
      throw new IndexerError(`Prowlarr request failed: ${term}`, 0);
    }
    if (!res.ok) {
      throw new IndexerError(`Prowlarr ${res.status} for ${term}`, res.status);
    }

    const body = (await res.json()) as unknown;
    if (Array.isArray(body)) return body as RawRelease[];
    // Tolerate a wrapped payload too, so a proxy reshaping the response works.
    const wrapped = body as { releases?: RawRelease[] };
    return Array.isArray(wrapped.releases) ? wrapped.releases : [];
  }

  /**
   * Search terms in preference order: exact ids first, then the title.
   * The IMDb id leads because it is what Prowlarr's movie search types
   * actually support on indexers such as YTS (`q`, `imdbId`; no `tmdbId`).
   */
  function queryTerms(query: IndexerQuery): string[] {
    const terms: string[] = [];
    const imdbId = normalizeImdbId(query.imdbId);
    if (imdbId) terms.push(`imdbid:${imdbId}`);
    if (typeof query.tmdbId === 'number' && Number.isFinite(query.tmdbId)) {
      terms.push(`tmdbid:${query.tmdbId}`);
    }
    const title = sanitizeTitle(query.title);
    if (title) terms.push(title);
    return terms;
  }

  function toCandidate(
    raw: RawRelease,
    query: IndexerQuery,
    includeRejected: boolean,
  ): IndexerCandidate | null {
    const title = asText(raw.title);
    const infoHash = asText(raw.infoHash)?.toLowerCase() ?? null;
    if (!title) return null;
    if (raw.protocol !== 'torrent') return null;

    const release = parseRelease(title);
    const rejectedReason = rejectionReason(release);
    if (rejectedReason !== null && !includeRejected) return null;
    if (!matchesRequest(raw, release, query)) return null;

    const base: ScoreableRelease = {
      release,
      size: asNumber(raw.size),
      seeders: asNumber(raw.seeders),
    };
    return {
      ...base,
      title,
      leechers: asNumber(raw.leechers),
      protocol: 'torrent',
      downloadUrl: asText(raw.downloadUrl),
      magnetUrl: asText(raw.magnetUrl),
      infoHash,
      indexer: asText(raw.indexer),
      release,
      score: score(base, profile, qualityOptions),
      rejectedReason,
    };
  }

  /** Results depend on the identity of the request, so it is in the key. */
  function cacheKeyFor(terms: string[], query: IndexerQuery): string {
    const identity = [
      query.tmdbId ?? '',
      normalizeImdbId(query.imdbId) ?? '',
      query.year ?? '',
    ].join('/');
    return `${terms.join('|')}#${identity}`;
  }

  return {
    async search(
      query: IndexerQuery,
      searchOptions: IndexerSearchOptions = {},
    ) {
      const includeRejected = searchOptions.includeRejected === true;
      const terms = queryTerms(query);
      if (terms.length === 0) return [];

      const key = `${cacheKeyFor(terms, query)}#${includeRejected ? 'all' : 'picked'}`;
      const hit = cache.get(key);
      if (hit && hit.expiresAt > now()) return hit.value;

      let raw: RawRelease[] = [];
      for (const term of terms) {
        raw = await rawSearch(term);
        // Id search is exact; only fall back when it found nothing.
        if (raw.length > 0) break;
      }

      const candidates: IndexerCandidate[] = [];
      for (const release of raw) {
        const candidate = toCandidate(release, query, includeRejected);
        if (candidate) candidates.push(candidate);
      }
      // Best first. A rejected release scores `-Infinity`, so it sorts last
      // without ever making the comparison NaN.
      candidates.sort((a, b) => compareScores(a.score, b.score));
      const capped = candidates.slice(0, limit);

      cache.set(key, { expiresAt: now() + cacheTtlMs, value: capped });
      return capped;
    },
  };
}
