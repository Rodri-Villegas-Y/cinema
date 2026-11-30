/**
 * Same-origin API client.
 *
 * Every URL is relative (`/api/...`): in development Vite proxies it to the
 * backend, in production the backend serves both the SPA and the API. The
 * session lives in an httpOnly cookie, so the client only sends the cookie
 * and never sees a token.
 */

import type { PlaybackCapabilities } from './playback';
import { expireSession } from './session';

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

export const QUALITY_PROFILES = ['auto', 'max', 'minimal', 'manual'] as const;

export type QualityProfile = (typeof QUALITY_PROFILES)[number];

/** Media state machine; subtitle state is independent of it. */
export type MediaState =
  | 'requested'
  | 'searching'
  | 'downloading'
  | 'importing'
  | 'ready'
  | 'no-torrent-found'
  | 'stalled'
  | 'rejected'
  | 'failed';

export type SubtitleState =
  | 'pending'
  | 'searching'
  | 'syncing'
  | 'translating'
  | 'generating'
  | 'ready'
  | 'none'
  | 'failed';

/** One row of the library, as GET /api/library/items returns it. */
export interface LibraryItem {
  id: number;
  tmdbId: number;
  imdbId: string | null;
  mediaType: string;
  title: string;
  year: number | null;
  mediaState: MediaState;
  subtitleState: SubtitleState;
  qualityProfile: string;
  selectedTitle: string | null;
  selectedInfoHash: string | null;
  selectedQuality: string | null;
  downloadPath: string | null;
  filePath: string | null;
  mediaReadyAt: number | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

/** One indexer hit the detail page may show (availability is on demand). */
export interface ReleaseCandidate {
  title: string;
  size: number;
  seeders: number;
  leechers: number;
  indexer: string;
  score: number;
  year: number | null;
  resolution: string | null;
  source: string | null;
  codec: string | null;
  bitDepth: number | null;
  audio: string | null;
  group: string | null;
  proper: boolean;
  repack: boolean;
  complete: boolean;
}

export interface Availability {
  available: boolean;
  candidates: ReleaseCandidate[];
}

export interface DownloadRequest {
  tmdbId: number;
  qualityProfile?: QualityProfile;
}

/** `selected` is absent when no release matched the quality profile. */
export interface DownloadAccepted {
  item: LibraryItem;
  selected?: ReleaseCandidate;
}

export interface PlaybackStream {
  streamUrl: string;
}

export const loginPath = '/api/auth/login';
export const logoutPath = '/api/auth/logout';
export const mePath = '/api/auth/me';
export const homePath = '/api/catalog/home';
export const genresPath = '/api/catalog/genres';
export const playbackBasePath = '/api/playback';
export const libraryItemsPath = '/api/library/items';
export const libraryRequestPath = '/api/library/request';
export const libraryAvailabilityPath = '/api/library/availability';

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
  playback: playbackBasePath,
  libraryItems: libraryItemsPath,
  libraryRequest: libraryRequestPath,
  libraryAvailability: libraryAvailabilityPath,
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

/** Start a playback session for a library item (returns the stream URL). */
export function playbackStartPath(itemId: number): string {
  return `${playbackBasePath}/${itemId}/start`;
}

/** On-demand indexer check for the detail page. */
export function availabilityPath(tmdbId: number): string {
  return `${libraryAvailabilityPath}?tmdbId=${tmdbId}`;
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

  if (!res.ok) {
    const code = await readErrorCode(res);
    // A 401 on anything but the login form means the session cookie is gone:
    // the app shell shows the login screen instead of a dead end.
    if (res.status === 401 && path !== loginPath) expireSession();
    throw new ApiError(res.status, code);
  }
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
  libraryItems: () => request<{ items: LibraryItem[] }>(libraryItemsPath),
  availability: (tmdbId: number) =>
    request<Availability>(availabilityPath(tmdbId)),
  requestDownload: (body: DownloadRequest) =>
    request<DownloadAccepted>(libraryRequestPath, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  startPlayback: (itemId: number, capabilities?: PlaybackCapabilities) =>
    request<PlaybackStream>(playbackStartPath(itemId), {
      method: 'POST',
      body: JSON.stringify({ capabilities: capabilities ?? {} }),
    }),
};
