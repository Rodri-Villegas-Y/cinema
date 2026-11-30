/**
 * Same-origin API client.
 *
 * Every URL is relative (`/api/...`): in development Vite proxies it to the
 * backend, in production the backend serves both the SPA and the API. The
 * session lives in an httpOnly cookie, so the client only sends the cookie
 * and never sees a token.
 */

export interface Genre {
  id: number;
  name: string;
}

export interface Movie {
  id: number;
  title: string;
  year: number | null;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  genres: Genre[];
  voteAverage: number;
  releaseDate: string | null;
  originalLanguage: string;
  adult: boolean;
}

export interface MoviePage {
  page: number;
  totalPages: number;
  totalResults: number;
  results: Movie[];
}

export interface HomeFeed {
  newOnDigital: Movie[];
  trending: Movie[];
}

export interface MovieListQuery {
  genreId?: number | null;
  originCountry?: string | null;
  page?: number;
}

export const loginPath = '/api/auth/login';
export const logoutPath = '/api/auth/logout';
export const mePath = '/api/auth/me';
export const homePath = '/api/catalog/home';
export const genresPath = '/api/catalog/genres';

const moviesPath = '/api/catalog/movies';
const searchBasePath = '/api/catalog/search';
const movieBasePath = '/api/catalog/movie';

export const API_PATHS = {
  login: loginPath,
  logout: logoutPath,
  me: mePath,
  home: homePath,
  genres: genresPath,
  movies: moviesPath,
  search: searchBasePath,
  movie: movieBasePath,
} as const;

export function movieListPath(query: MovieListQuery): string {
  const search = new URLSearchParams();
  if (query.genreId) search.set('genreId', String(query.genreId));
  if (query.originCountry) {
    search.set('originCountry', query.originCountry.toUpperCase());
  }
  search.set('page', String(query.page ?? 1));
  return `${moviesPath}?${search.toString()}`;
}

export function searchPath(term: string): string {
  return `${searchBasePath}?q=${encodeURIComponent(term)}`;
}

export function moviePath(tmdbId: number): string {
  return `${movieBasePath}/${tmdbId}`;
}

/** A failed API call: `status` is the HTTP status (0 = network failure). */
export class ApiError extends Error {
  readonly status: number;
  /** Backend error code such as `invalid_password`, when it sent one. */
  readonly code: string | null;

  constructor(status: number, code: string | null) {
    super(code ?? `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

async function readErrorCode(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'same-origin',
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string>) },
    });
  } catch {
    throw new ApiError(0, 'network');
  }

  if (!res.ok) throw new ApiError(res.status, await readErrorCode(res));
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  me: () => request<{ authenticated: boolean }>(mePath),
  login: (password: string) =>
    request<{ ok: boolean }>(loginPath, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () => request<{ ok: boolean }>(logoutPath, { method: 'POST' }),
  home: () => request<HomeFeed>(homePath),
  genres: () => request<Genre[]>(genresPath),
  movies: (query: MovieListQuery) => request<MoviePage>(movieListPath(query)),
  search: (term: string) => request<MoviePage>(searchPath(term)),
  movie: (tmdbId: number) => request<Movie>(moviePath(tmdbId)),
};
