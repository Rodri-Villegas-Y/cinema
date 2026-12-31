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

/** One billed cast member of a movie's credits (S14). */
export interface TmdbCastMember {
  id: number;
  name: string;
  /** Role played; `""` when TMDB has none (some documentary appearances). */
  character: string;
  profilePath: string | null;
  /** TMDB billing order, ascending; the lowest is the lead. */
  order: number;
}

/** A crew member with job `Director` (S14). */
export interface TmdbDirector {
  id: number;
  name: string;
}

/**
 * The detail payload: everything a list row carries plus the fields the
 * `/movie/{id}` screen shows and no list can afford (S10, S11, S14).
 */
export interface TmdbMovieDetails extends TmdbMovie {
  /** The title in the movie's own language; `""` when TMDB has none. */
  originalTitle: string;
  /** Minutes; `null` when TMDB has no runtime. */
  runtime: number | null;
  /** Top-billed cast only, already ordered and capped at `MAIN_CAST_LIMIT`. */
  cast: TmdbCastMember[];
  directors: TmdbDirector[];
  /** TMDB `origin_country` codes (`KR`, `US`, ...); empty when absent. */
  originCountry: string[];
  /** YouTube id of the main trailer; `null` when TMDB has none (S20). */
  trailerKey: string | null;
}

/** How many billed cast members the detail screen gets (S14). */
export const MAIN_CAST_LIMIT = 10;

export interface DiscoverQuery {
  genreId?: number;
  originCountry?: string;
  /** Inclusive primary-release-date window, in whole years. */
  yearFrom?: number;
  yearTo?: number;
  /** TMDB person id to `with_cast` (one actor/actress). */
  castId?: number;
  /** TMDB person id to `with_crew` (one director). */
  directorId?: number;
  page?: number;
}

/** One hit of the person typeahead (cast/director filters). */
export interface TmdbPerson {
  id: number;
  name: string;
  /** `Acting` or `Directing`; the UI labels the two pickers with it. */
  knownForDepartment: string;
  profilePath: string | null;
}

export interface Tmdb {
  genres(): Promise<TmdbGenre[]>;
  /** Digital releases only: that is what actually exists on indexers. */
  newOnDigital(): Promise<TmdbPage>;
  trending(): Promise<TmdbPage>;
  discover(query: DiscoverQuery): Promise<TmdbPage>;
  search(query: string): Promise<TmdbPage>;
  /** `/search/person`: the actor/director filters pick ids from here. */
  searchPeople(query: string): Promise<TmdbPerson[]>;
  /**
   * `/movie/{id}` with `append_to_response=credits,videos`: one upstream call, so a
   * details page stays inside TMDB's rate limit.
   */
  movieDetails(tmdbId: number): Promise<TmdbMovieDetails>;
  /**
   * The movie's English title (`/movie/{id}?language=en-US`), `null` when TMDB
   * has none. Only the release search uses it (T1/S1): text-only indexers
   * index the English name, and the details endpoint answers in the UI
   * language. Cached like every other call, so the extra term costs one
   * request per movie.
   */
  englishTitle(tmdbId: number): Promise<string | null>;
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

interface RawCastMember {
  id?: number;
  name?: string;
  character?: string;
  profile_path?: string | null;
  order?: number;
}

interface RawCrewMember {
  id?: number;
  name?: string;
  job?: string;
}

/** Rest of `/movie/{id}` and the `credits` block it was asked to append. */
interface RawMovieDetails extends RawMovie {
  original_title?: string;
  runtime?: number | null;
  origin_country?: unknown;
  credits?: {
    cast?: RawCastMember[];
    crew?: RawCrewMember[];
  };
  videos?: {
    results?: RawVideo[];
  };
}

interface RawVideo {
  key?: unknown;
  site?: string;
  type?: string;
  official?: boolean;
}

interface RawPage {
  page?: number;
  total_pages?: number;
  total_results?: number;
  results?: RawMovie[];
}

interface RawPerson {
  id?: number;
  name?: string;
  known_for_department?: string;
  profile_path?: string | null;
}

interface RawPersonPage {
  results?: RawPerson[];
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

/**
 * The billed cast, lead first and capped (S14). TMDB sends the rows in
 * billing order already, but the order is part of the contract we depend on,
 * so it is sorted here instead of trusted. A row without an id or a name is
 * skipped rather than rendered as a blank person.
 */
function mapCast(raw: RawCastMember[] | undefined): TmdbCastMember[] {
  const cast: TmdbCastMember[] = [];
  for (const member of raw ?? []) {
    if (typeof member.id !== 'number' || typeof member.name !== 'string') {
      continue;
    }
    cast.push({
      id: member.id,
      name: member.name,
      character: member.character ?? '',
      profilePath: member.profile_path ?? null,
      // A row TMDB forgot to bill keeps its position in the list.
      order:
        typeof member.order === 'number' ? member.order : cast.length,
    });
  }
  // `Array.prototype.sort` is stable, so equal orders keep TMDB's order.
  cast.sort((a, b) => a.order - b.order);
  return cast.slice(0, MAIN_CAST_LIMIT);
}

/** The crew members with job `Director`, once each, in credit order. */
function mapDirectors(raw: RawCrewMember[] | undefined): TmdbDirector[] {
  const directors: TmdbDirector[] = [];
  const seen = new Set<number>();
  for (const member of raw ?? []) {
    if (member.job !== 'Director') continue;
    if (typeof member.id !== 'number' || typeof member.name !== 'string') {
      continue;
    }
    if (seen.has(member.id)) continue;
    seen.add(member.id);
    directors.push({ id: member.id, name: member.name });
  }
  return directors;
}

/** A plain YouTube id: it ends up inside an embed URL, so nothing else passes. */
const YOUTUBE_KEY = /^[A-Za-z0-9_-]{6,20}$/;

/**
 * The main trailer (S20): the first official YouTube `Trailer` in TMDB's
 * order, else the first unofficial one; teasers, clips and other sites never
 * count.
 */
function mapTrailerKey(raw: RawVideo[] | undefined): string | null {
  const trailers = (raw ?? []).filter(
    (video): video is RawVideo & { key: string } =>
      video.site === 'YouTube' &&
      video.type === 'Trailer' &&
      typeof video.key === 'string' &&
      YOUTUBE_KEY.test(video.key),
  );
  return (trailers.find((video) => video.official === true) ?? trailers[0])?.key ?? null;
}

function mapOriginCountry(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (code): code is string => typeof code === 'string' && code.length > 0,
  );
}

function mapMovieDetails(raw: RawMovieDetails): TmdbMovieDetails {
  // TMDB reports an unknown runtime as 0 (or null): a zero-minute film does
  // not exist, so both mean "no runtime" and the UI hides it (S11).
  const runtime =
    typeof raw.runtime === 'number' && Number.isFinite(raw.runtime) && raw.runtime > 0
      ? Math.round(raw.runtime)
      : null;
  return {
    ...mapMovie(raw),
    originalTitle: raw.original_title ?? '',
    runtime,
    cast: mapCast(raw.credits?.cast),
    directors: mapDirectors(raw.credits?.crew),
    originCountry: mapOriginCountry(raw.origin_country),
    trailerKey: mapTrailerKey(raw.videos?.results),
  };
}

function mapPerson(raw: RawPerson): TmdbPerson {
  return {
    id: raw.id ?? 0,
    name: raw.name ?? '',
    knownForDepartment: raw.known_for_department ?? '',
    profilePath: raw.profile_path ?? null,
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

    async discover({
      genreId,
      originCountry,
      yearFrom,
      yearTo,
      castId,
      directorId,
      page,
    }: DiscoverQuery) {
      // Genre/country combine with the year window, the cast and the crew
      // (TMDB ANDs every `with_*` filter), e.g. Korean thrillers 2000–2024
      // with Song Kang-ho: with_genres=53&with_origin_country=KR&…
      const raw = await get<RawPage>('/discover/movie', {
        with_genres: genreId,
        with_origin_country: originCountry,
        'primary_release_date.gte':
          yearFrom === undefined ? undefined : `${yearFrom}-01-01`,
        'primary_release_date.lte':
          yearTo === undefined ? undefined : `${yearTo}-12-31`,
        with_cast: castId,
        with_crew: directorId,
        page,
      });
      return mapPage(raw);
    },

    async search(query: string) {
      return mapPage(await get<RawPage>('/search/movie', { query }));
    },

    async searchPeople(query: string) {
      const raw = await get<RawPersonPage>('/search/person', { query });
      return (raw.results ?? []).map(mapPerson);
    },

    async movieDetails(tmdbId: number) {
      // Credits in the same response: the detail screen needs cast and
      // directors, and a second call would double the rate-limit cost (S14).
      const raw = await get<RawMovieDetails>(`/movie/${tmdbId}`, {
        append_to_response: 'credits,videos',
        // The UI language first, English as the usual fallback (S20).
        include_video_language: `${language.slice(0, 2)},en,null`,
      });
      return mapMovieDetails(raw);
    },

    async englishTitle(tmdbId: number) {
      // An explicit `language` beats the instance one in `get`, and it is part
      // of the cache key, so this response never overwrites the localized
      // details entry.
      const raw = await get<RawMovie>(`/movie/${tmdbId}`, {
        language: 'en-US',
      });
      const title = typeof raw.title === 'string' ? raw.title.trim() : '';
      return title.length > 0 ? title : null;
    },
  };
}
