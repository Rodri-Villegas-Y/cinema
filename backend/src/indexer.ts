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
  pickRelease,
  rejectionReason,
  score,
  type QualityOptions,
  type QualityProfile,
  type ScoreableRelease,
} from './quality.js';
import type { Tmdb, TmdbMovieDetails } from './tmdb.js';

const DEFAULT_CACHE_TTL_MS = 2 * 60 * 1000;
const DEFAULT_LIMIT = 20;
/** 2000 = Movies in the newznab/torznab category tree. */
const MOVIE_CATEGORY = 2000;
/**
 * Prowlarr is asked once per search term. A handful in flight keeps a search
 * snappy without turning every request into a storm over the 80+ indexers
 * Prowlarr fans out to.
 */
const MAX_PARALLEL_TERMS = 4;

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
  /**
   * Which kind of search term found this release (L6). `id` means an
   * `imdbid:` / `tmdbid:` query returned it and Prowlarr's ids back the claim;
   * `text` means only a title query did, so its own name is all the evidence
   * there is. The same torrent found by both counts as `id`. The automatic
   * pick prefers `id` candidates (`autoPickPool`); this field is internal and
   * never leaves the backend.
   */
  found: 'id' | 'text';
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
   * Every other name the movie is known by (T1/S1): TMDB's original title and
   * its English title. Only the id-capable indexers (YTS, RuTor) answer an id
   * query; the rest are text-only, so the title they index is the only way to
   * reach them. Sanitized, deduplicated case-insensitively and skipped when
   * empty.
   */
  altTitles?: string[];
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

/**
 * Leading articles that never identify a movie (L6): "Matrix" and "The
 * Matrix" are the same film, "Fabuleux Destin…" and "Le Fabuleux Destin…"
 * too, while "The Matrix Reloaded" stays another movie.
 */
const LEADING_ARTICLES = new Set([
  'the',
  'el',
  'la',
  'los',
  'las',
  'le',
  'les',
  'un',
  'una',
]);

/**
 * Comparison form of a title (L6): decomposed and stripped of its diacritics
 * (`Amélie` = `Amelie`), lowercased, every run of non letter/digit turned into
 * one space (`\p{L}`/`\p{N}`, so Hangul/CJK words survive whole) and trimmed.
 */
export function normalizeTitleForMatch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The normalized title without its first word when that word is an article. */
function withoutLeadingArticle(title: string): string {
  const space = title.indexOf(' ');
  if (space < 0) return title;
  return LEADING_ARTICLES.has(title.slice(0, space))
    ? title.slice(space + 1)
    : title;
}

/**
 * Do two names label the same movie? Equal after normalization, or equal once
 * a leading article is dropped on both sides (L6).
 */
function sameTitle(left: string, right: string): boolean {
  const a = normalizeTitleForMatch(left);
  const b = normalizeTitleForMatch(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return withoutLeadingArticle(a) === withoutLeadingArticle(b);
}

/**
 * S2 + L6: a release that only the text search found has to prove it is the
 * right movie from its own name — no ids came back with it. The name must
 * carry the year (±1: release and premiere dates disagree upstream; a name
 * with no year is unusable) **and** its parsed title must be one of the names
 * the movie is known by. The year alone cannot tell sequels apart: The Matrix,
 * The Matrix Reloaded and The Matrix Revolutions are all 1999 releases.
 */
function strictTextMatch(
  release: ParsedRelease,
  query: IndexerQuery,
): boolean {
  if (release.year === undefined) return false;
  if (typeof query.year === 'number' && Number.isFinite(query.year)) {
    if (Math.abs(release.year - query.year) > 1) return false;
  }
  return titleMatchesQuery(release.title, query);
}

/** Is this release title one of the names the requested movie is known by? */
function titleMatchesQuery(releaseTitle: string, query: IndexerQuery): boolean {
  for (const variant of [query.title, ...(query.altTitles ?? [])]) {
    if (typeof variant !== 'string') continue;
    if (sameTitle(releaseTitle, variant)) return true;
  }
  return false;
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

/**
 * The one place that decides what an indexer search asks for (T1/S1): the ids
 * TMDB knows, the year (which separates sequels and remakes that share a
 * title) and every name the movie is known by.
 *
 * Shared by the library routes and the download fallback chain (L6) so a retry
 * searches exactly what the first attempt searched instead of the localized
 * title only: the ids reach the indexers that support an id search (YTS,
 * RuTor), the 80+ text-only ones (The Pirate Bay, 1337x…) are only reachable
 * through the titles, and the localized title alone is not enough — a Spanish
 * title is only in the Spanish dubs' names, while the original and the English
 * titles find the rest (live evidence L2).
 *
 * The English title is a `language=en-US` details call; TMDB failing there or
 * having no English title only means the search runs without that variant.
 */
export async function searchQueryFor(
  tmdb: Pick<Tmdb, 'englishTitle'>,
  tmdbId: number,
  movie: Pick<TmdbMovieDetails, 'imdbId' | 'title' | 'originalTitle' | 'year'>,
): Promise<IndexerQuery> {
  const english = await tmdb.englishTitle(tmdbId).catch(() => null);
  return {
    tmdbId,
    imdbId: movie.imdbId ?? undefined,
    title: movie.title,
    // Sanitized, deduped and emptied by the indexer, which owns the query
    // shape: one place decides which terms are worth a request.
    altTitles: [movie.originalTitle, english ?? ''],
    year: movie.year ?? undefined,
  };
}

/**
 * The candidates an automatic pick may choose from (L6): the ones an id term
 * found when there is at least one eligible (not always-rejected) one, else
 * every candidate.
 *
 * Adding a text-only indexer must not change what a normal Download fetches
 * for a movie the id indexers already know — live evidence L6 moved The Matrix
 * from its YTS BRRip to a 7.6 GB text-only WEB-DL — while a movie only the
 * text indexers have still downloads. Text hits are the fallback, never a
 * preference.
 */
export function autoPickPool<T extends IndexerCandidate>(
  candidates: readonly T[],
  profile: QualityProfile,
  options: QualityOptions = {},
): T[] {
  const byId = candidates.filter((candidate) => candidate.found === 'id');
  const eligible = byId.some((candidate) =>
    Number.isFinite(score(candidate, profile, options)),
  );
  return eligible ? byId : [...candidates];
}

/**
 * The release a normal Download takes: `pickRelease` over `autoPickPool`, so
 * the request flow, the availability hint, the download fallback chain, the
 * better-version search and the picker's *Recommended* row all agree (L6).
 */
export function pickAutoRelease<T extends IndexerCandidate>(
  candidates: readonly T[],
  profile: QualityProfile,
  options: QualityOptions = {},
): T | null {
  return pickRelease(autoPickPool(candidates, profile, options), profile, options);
}

/**
 * One Prowlarr search term. The kind decides the matching rule: an id term is
 * resolved exactly by Prowlarr's movie search types, while a text term only
 * finds whatever each indexer's own name search happens to return, so it is
 * held to the stricter identity rule (`strictTextMatch`, S2).
 */
interface SearchTerm {
  value: string;
  kind: 'id' | 'text';
}

/** A merged candidate and whether an id term is what found it. */
interface MergedCandidate {
  candidate: IndexerCandidate;
  byId: boolean;
}

/**
 * Search terms, in preference order: exact ids first, then every title
 * variant.
 *
 * The IMDb id leads because it is what Prowlarr's movie search types actually
 * support on indexers such as YTS (`q`, `imdbId`; no `tmdbId`). The titles
 * come last but are always sent: the 83 text-only public indexers (The Pirate
 * Bay, 1337x, LimeTorrents…) answer nothing else (T1/S1).
 */
function queryTerms(query: IndexerQuery): SearchTerm[] {
  const terms: SearchTerm[] = [];
  const seen = new Set<string>();
  const add = (kind: SearchTerm['kind'], value: string): void => {
    const key = value.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    terms.push({ kind, value });
  };

  const imdbId = normalizeImdbId(query.imdbId);
  if (imdbId) add('id', `imdbid:${imdbId}`);
  if (typeof query.tmdbId === 'number' && Number.isFinite(query.tmdbId)) {
    add('id', `tmdbid:${query.tmdbId}`);
  }
  for (const variant of [query.title, ...(query.altTitles ?? [])]) {
    const title = sanitizeTitle(typeof variant === 'string' ? variant : '');
    if (title) add('text', title);
  }
  return terms;
}

/**
 * Identity of a candidate across result sets: the info hash when the indexer
 * sent one (the same torrent on two indexers is one choice), else the indexer
 * and the name — which is all a hash-less release has to be matched by, and
 * all it could ever be sent back as.
 */
function candidateKey(candidate: IndexerCandidate): string {
  if (candidate.infoHash !== null) return `hash:${candidate.infoHash}`;
  return `name:${(candidate.indexer ?? '').toLowerCase()}|${candidate.title.toLowerCase()}`;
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
   * Every term is its own Prowlarr request, a few at a time. A text term is an
   * extra chance to find the movie, never a requirement: one failing indexer
   * group must not throw away what the others found. Only when *every* term
   * failed is the search itself failed.
   */
  async function runTerms(
    terms: SearchTerm[],
  ): Promise<{ results: (RawRelease[] | null)[]; errors: unknown[] }> {
    const results: (RawRelease[] | null)[] = terms.map(() => null);
    const errors: unknown[] = terms.map(() => null);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= terms.length) return;
        try {
          results[index] = await rawSearch(terms[index].value);
        } catch (error) {
          errors[index] = error;
        }
      }
    };
    // Results stay in term order whatever finishes first, so the merge below
    // is deterministic.
    await Promise.all(
      Array.from(
        { length: Math.min(MAX_PARALLEL_TERMS, terms.length) },
        () => worker(),
      ),
    );
    return { results, errors };
  }

  function toCandidate(
    raw: RawRelease,
    query: IndexerQuery,
    includeRejected: boolean,
    source: SearchTerm['kind'],
  ): IndexerCandidate | null {
    const title = asText(raw.title);
    const infoHash = asText(raw.infoHash)?.toLowerCase() ?? null;
    if (!title) return null;
    if (raw.protocol !== 'torrent') return null;

    const release = parseRelease(title);
    const rejectedReason = rejectionReason(release);
    if (rejectedReason !== null && !includeRejected) return null;
    if (!matchesRequest(raw, release, query)) return null;
    // S2: the ids an indexer sends are authoritative (`matchesRequest`), but a
    // release the text search found has nothing but its own name to prove it.
    if (source === 'text' && !strictTextMatch(release, query)) return null;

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
      found: source === 'id' ? 'id' : 'text',
      release,
      score: score(base, profile, qualityOptions),
      rejectedReason,
    };
  }

  /**
   * Merge every result set into one list (T1/S1): the same torrent is offered
   * by several indexers, so one info hash can arrive from more than one term.
   * One candidate survives — the copy an id term found (that is the
   * authoritative identity), else the copy with the healthier swarm.
   */
  function mergeResults(
    terms: SearchTerm[],
    results: (RawRelease[] | null)[],
    query: IndexerQuery,
    includeRejected: boolean,
  ): IndexerCandidate[] {
    const merged = new Map<string, MergedCandidate>();
    for (let index = 0; index < terms.length; index += 1) {
      const raw = results[index];
      if (!raw) continue;
      const byId = terms[index].kind === 'id';
      for (const release of raw) {
        const candidate = toCandidate(
          release,
          query,
          includeRejected,
          terms[index].kind,
        );
        if (!candidate) continue;
        const key = candidateKey(candidate);
        const existing = merged.get(key);
        if (!existing) {
          merged.set(key, { candidate, byId });
          continue;
        }
        const better =
          (byId && !existing.byId) ||
          (byId === existing.byId &&
            candidate.seeders > existing.candidate.seeders);
        if (better) merged.set(key, { candidate, byId });
      }
    }
    return [...merged.values()].map((entry) => entry.candidate);
  }

  /** Results depend on the identity of the request, so it is in the key. */
  function cacheKeyFor(terms: SearchTerm[], query: IndexerQuery): string {
    const identity = [
      query.tmdbId ?? '',
      normalizeImdbId(query.imdbId) ?? '',
      query.year ?? '',
    ].join('/');
    // The terms carry the title variants, so a new variant is a new entry.
    const searched = terms.map((term) => `${term.kind}:${term.value}`).join('|');
    return `${searched}#${identity}`;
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

      const { results, errors } = await runTerms(terms);
      if (results.every((raw) => raw === null)) {
        // Nothing answered: that is an upstream outage, and the route maps the
        // error's status exactly as it always did.
        throw errors.find((error) => error !== null);
      }

      const candidates = mergeResults(
        terms,
        results,
        query,
        includeRejected,
      );
      // Best first. A rejected release scores `-Infinity`, so it sorts last
      // without ever making the comparison NaN.
      candidates.sort((a, b) => compareScores(a.score, b.score));
      const capped = candidates.slice(0, limit);

      cache.set(key, { expiresAt: now() + cacheTtlMs, value: capped });
      return capped;
    },
  };
}
