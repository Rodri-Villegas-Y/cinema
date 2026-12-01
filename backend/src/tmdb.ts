/**
 * TMDB catalog client — a thin proxy plus an in-memory TTL cache.
 *
 * Responses are mapped to the compact shapes below so the UI never sees raw
 * TMDB payloads. Every request carries `api_key`, a fixed `language` and
 * `include_adult=false`.
 */

const DEFAULT_LANGUAGE = 'es-ES';
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

export interface TmdbGenre {
  id: number;
  name: string;
}

export interface TmdbMovie {
  id: number;
  /**
   * IMDb id (`tt…`) as returned by the details endpoint. Some indexers
   * (YTS through Prowlarr) can only be searched by IMDb id, and more than one
   * movie can share a title, so it is stored on the item at request time.
   */
  imdbId: string | null;
  title: string;
  year: number | null;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  /** Id + name on details; list endpoints only carry ids upstream. */
  genres: TmdbGenre[];
  voteAverage: number;
  releaseDate: string | null;
  originalLanguage: string;
  adult: boolean;
}

export interface TmdbPage {
  page: number;
  totalPages: number;
  totalResults: number;
  results: TmdbMovie[];
}

export interface DiscoverQuery {
  genreId?: number;
  originCountry?: string;
  page?: number;
}

export interface Tmdb {
  genres(): Promise<TmdbGenre[]>;
  /** Digital releases only: that is what actually exists on indexers. */
  newOnDigital(): Promise<TmdbPage>;
  trending(): Promise<TmdbPage>;
  discover(query: DiscoverQuery): Promise<TmdbPage>;
  search(query: string): Promise<TmdbPage>;
  movieDetails(tmdbId: number): Promise<TmdbMovie>;
}

export type FetchLike = (url: string) => Promise<Response>;

export interface TmdbOptions {
  baseUrl: string;
  apiKey: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: FetchLike;
  language?: string;
  cacheTtlMs?: number;
  /** Injectable clock for cache-expiry tests. */
  now?: () => number;
}

/** Upstream failure; `status` is TMDB's HTTP status (0 = network error). */
export class TmdbError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'TmdbError';
    this.status = status;
  }
}

interface RawGenre {
  id?: number;
  name?: string;
}

interface RawMovie {
  id?: number;
  imdb_id?: string;
  title?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genres?: RawGenre[];
  vote_average?: number;
  release_date?: string;
  original_language?: string;
  adult?: boolean;
}

interface RawPage {
  page?: number;
  total_pages?: number;
  total_results?: number;
  results?: RawMovie[];
}

type Params = Record<string, string | number | undefined>;

function mapGenres(raw: RawGenre[] | undefined): TmdbGenre[] {
  const genres: TmdbGenre[] = [];
  for (const genre of raw ?? []) {
    if (typeof genre.id === 'number' && typeof genre.name === 'string') {
      genres.push({ id: genre.id, name: genre.name });
    }
  }
  return genres;
}

function mapMovie(raw: RawMovie): TmdbMovie {
  const releaseDate = raw.release_date || null;
  const year = releaseDate
    ? Number.parseInt(releaseDate.slice(0, 4), 10)
    : Number.NaN;
  return {
    id: raw.id ?? 0,
    imdbId: raw.imdb_id ? raw.imdb_id : null,
    title: raw.title ?? '',
    year: Number.isNaN(year) ? null : year,
    overview: raw.overview ?? '',
    posterPath: raw.poster_path ?? null,
    backdropPath: raw.backdrop_path ?? null,
    genres: mapGenres(raw.genres),
    voteAverage: raw.vote_average ?? 0,
    releaseDate,
    originalLanguage: raw.original_language ?? '',
    adult: raw.adult ?? false,
  };
}

function mapPage(raw: RawPage): TmdbPage {
  return {
    page: raw.page ?? 1,
    totalPages: raw.total_pages ?? 1,
    totalResults: raw.total_results ?? 0,
    results: (raw.results ?? []).map(mapMovie),
  };
}

/** Same key for equivalent requests, whatever the param order was. */
function cacheKey(endpoint: string, params: Params): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.append(key, String(value));
  }
  search.sort();
  return `${endpoint}?${search.toString()}`;
}

export function createTmdb(options: TmdbOptions): Tmdb {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const { apiKey } = options;
  const language = options.language ?? DEFAULT_LANGUAGE;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  const doFetch: FetchLike = options.fetch ?? ((url) => globalThis.fetch(url));

  const cache = new Map<string, { expiresAt: number; value: unknown }>();

  async function get<T>(endpoint: string, params: Params = {}): Promise<T> {
    const key = cacheKey(endpoint, params);
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now()) return hit.value as T;

    const url = new URL(`${baseUrl}${endpoint}`);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('language', language);
    url.searchParams.set('include_adult', 'false');
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined && value !== '') {
        url.searchParams.set(name, String(value));
      }
    }

    let res: Response;
    try {
      res = await doFetch(url.toString());
    } catch {
      throw new TmdbError(`TMDB request failed: ${endpoint}`, 0);
    }
    if (!res.ok) {
      throw new TmdbError(`TMDB ${res.status} for ${endpoint}`, res.status);
    }

    const body = (await res.json()) as T;
    cache.set(key, { expiresAt: now() + cacheTtlMs, value: body });
    return body;
  }

  return {
    async genres() {
      const raw = await get<{ genres?: RawGenre[] }>('/genre/movie/list');
      return mapGenres(raw.genres);
    },

    async newOnDigital() {
      // with_release_type=4 → digital releases (theatrical is mostly cams).
      const raw = await get<RawPage>('/discover/movie', {
        sort_by: 'release_date.desc',
        with_release_type: 4,
      });
      return mapPage(raw);
    },

    async trending() {
      return mapPage(await get<RawPage>('/trending/movie/week'));
    },

    async discover({ genreId, originCountry, page }: DiscoverQuery) {
      // Korean thriller → with_origin_country=KR&with_genres=53.
      const raw = await get<RawPage>('/discover/movie', {
        with_genres: genreId,
        with_origin_country: originCountry,
        page,
      });
      return mapPage(raw);
    },

    async search(query: string) {
      return mapPage(await get<RawPage>('/search/movie', { query }));
    },

    async movieDetails(tmdbId: number) {
      return mapMovie(await get<RawMovie>(`/movie/${tmdbId}`));
    },
  };
}
