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
  isRejected,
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
  infoHash: string | null;
  indexer: string | null;
  release: ParsedRelease;
  /** Quality score for the indexer's configured profile. */
  score: number;
}

export interface IndexerQuery {
  tmdbId?: number;
  imdbId?: string;
  title: string;
}

export interface Indexer {
  search(query: IndexerQuery): Promise<IndexerCandidate[]>;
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
  infoHash?: unknown;
  indexer?: unknown;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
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

  /** Search terms in preference order: ids first, then the title. */
  function queryTerms(query: IndexerQuery): string[] {
    const terms: string[] = [];
    if (typeof query.tmdbId === 'number' && Number.isFinite(query.tmdbId)) {
      terms.push(`tmdbid:${query.tmdbId}`);
    }
    if (query.imdbId) terms.push(`imdbid:${query.imdbId}`);
    const title = sanitizeTitle(query.title);
    if (title) terms.push(title);
    return terms;
  }

  function toCandidate(raw: RawRelease): IndexerCandidate | null {
    const title = asText(raw.title);
    const infoHash = asText(raw.infoHash);
    if (!title) return null;
    if (raw.protocol !== 'torrent') return null;

    const release = parseRelease(title);
    if (isRejected(release)) return null;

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
      infoHash,
      indexer: asText(raw.indexer),
      release,
      score: score(base, profile, qualityOptions),
    };
  }

  return {
    async search(query: IndexerQuery) {
      const terms = queryTerms(query);
      if (terms.length === 0) return [];

      const key = terms.join('|');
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
        const candidate = toCandidate(release);
        if (candidate) candidates.push(candidate);
      }
      candidates.sort((a, b) => b.score - a.score);
      const capped = candidates.slice(0, limit);

      cache.set(key, { expiresAt: now() + cacheTtlMs, value: capped });
      return capped;
    },
  };
}
