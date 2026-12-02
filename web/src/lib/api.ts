/**
 * Same-origin API client.
 *
 * Every URL is relative (`/api/...`): in development Vite proxies it to the
 * backend, in production the backend serves both the SPA and the API. The
 * session lives in an httpOnly cookie, so the client only sends the cookie
 * and never sees a token.
 */

import type { PlaybackCapabilities, PlaybackDelivery } from './playback';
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

/** One billed cast member of a movie's credits, lead first (S14). */
export interface CastMember {
  id: number;
  name: string;
  /** Role played; `""` when TMDB has none. */
  character: string;
  profilePath: string | null;
  /** TMDB billing order, ascending. */
  order: number;
}

/** A crew member with job `Director` (S14). */
export interface MovieDirector {
  id: number;
  name: string;
}

/**
 * The `/api/catalog/movie/{id}` payload: the list fields plus the ones only
 * the detail screen shows (S10, S11, S14).
 */
export interface MovieDetails extends Movie {
  /** Title in the movie's own language; `""` when TMDB has none. */
  originalTitle: string;
  /** Minutes; `null` when TMDB has no runtime. */
  runtime: number | null;
  /** Top-billed cast only, already capped at 10 in billing order. */
  cast: CastMember[];
  directors: MovieDirector[];
}

export interface HomeFeed {
  newOnDigital: Movie[];
  trending: Movie[];
}

export interface MovieListQuery {
  genreId?: number | null;
  originCountry?: string | null;
  yearFrom?: number | null;
  yearTo?: number | null;
  castId?: number | null;
  directorId?: number | null;
  page?: number;
}

/** One hit of `/api/catalog/people` (cast/director typeahead). */
export interface Person {
  id: number;
  name: string;
  /** `Acting` or `Directing`. */
  knownForDepartment: string;
  profilePath: string | null;
}

export interface PeopleResults {
  results: Person[];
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

/** Latest download measurement, sent only while the item downloads (S2). */
export interface DownloadProgress {
  /** 0..1. */
  fraction: number;
  downloadedBytes: number;
  /** 0 while qBittorrent still fetches the metadata. */
  totalBytes: number;
  /** Seconds left; `null` when qBittorrent has no estimate. */
  etaSeconds: number | null;
}

/** One row of the library, as GET /api/library/items returns it. */
export interface LibraryItem {
  id: number;
  tmdbId: number;
  imdbId: string | null;
  mediaType: string;
  title: string;
  year: number | null;
  /** TMDB `poster_path`; stored when the movie was requested (S5). */
  posterPath: string | null;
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
  /** Only while `mediaState` is `downloading`, otherwise `null` (S2). */
  progress: DownloadProgress | null;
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
  /** Same-origin URL: a `/api/playback/.../file` direct stream or HLS. */
  streamUrl: string;
  /**
   * `direct` = the original file over HTTP Range (`<video src>`); `hls` =
   * Jellyfin's HLS through hls.js or the element's native HLS (T9d).
   */
  delivery: PlaybackDelivery;
}

/** One subtitle track of an item, as the backend lists it. */
export interface SubtitleTrack {
  id: number;
  /** BCP-47-ish code (`es`, `en`, `ko`, `und`). */
  language: string;
  /** Display name from the backend (`Español`, `한국어`). */
  label: string;
  source: 'sidecar' | 'opensubtitles' | 'subdl' | 'translated' | 'generated';
  autoGenerated: boolean;
  /** Cue shift in ms, applied server-side when the file is served. */
  offsetMs: number;
}

export interface SubtitleTracks {
  tracks: SubtitleTrack[];
}

/** Stage of the per-item activity log (T17). */
export const EVENT_STAGES = [
  'request',
  'download',
  'import',
  'subtitles',
] as const;

export type EventStage = (typeof EVENT_STAGES)[number];

/** `warn` and `error` get their own colour in the activity log. */
export type EventLevel = 'info' | 'warn' | 'error';

/** One line of an item's activity log, as GET /api/library/:id/events sends it. */
export interface ItemEvent {
  id: number;
  /** Epoch ms of the transition. */
  at: number;
  stage: EventStage;
  level: EventLevel;
  message: string;
}

export interface ItemEvents {
  events: ItemEvent[];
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
export const subtitlesBasePath = '/api/subtitles';
export const settingsPath = '/api/settings';
export const storagePath = '/api/storage';
export const capabilitiesPath = '/api/capabilities';

const moviesPath = '/api/catalog/movies';
const searchBasePath = '/api/catalog/search';
const peopleBasePath = '/api/catalog/people';
const movieBasePath = '/api/catalog/movie';

export const API_PATHS = {
  login: loginPath,
  logout: logoutPath,
  me: mePath,
  home: homePath,
  genres: genresPath,
  movies: moviesPath,
  search: searchBasePath,
  people: peopleBasePath,
  movie: movieBasePath,
  playback: playbackBasePath,
  libraryItems: libraryItemsPath,
  libraryRequest: libraryRequestPath,
  libraryAvailability: libraryAvailabilityPath,
  subtitles: subtitlesBasePath,
} as const;

export function movieListPath(query: MovieListQuery): string {
  const search = new URLSearchParams();
  if (query.genreId) search.set('genreId', String(query.genreId));
  if (query.originCountry) {
    search.set('originCountry', query.originCountry.toUpperCase());
  }
  if (query.yearFrom) search.set('yearFrom', String(query.yearFrom));
  if (query.yearTo) search.set('yearTo', String(query.yearTo));
  if (query.castId) search.set('castId', String(query.castId));
  if (query.directorId) search.set('directorId', String(query.directorId));
  search.set('page', String(query.page ?? 1));
  return `${moviesPath}?${search.toString()}`;
}

export function searchPath(term: string): string {
  return `${searchBasePath}?q=${encodeURIComponent(term)}`;
}

/** Person typeahead for the cast/director filters (T2). */
export function peoplePath(term: string): string {
  return `${peopleBasePath}?q=${encodeURIComponent(term)}`;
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

/** Track list of one library item. */
export function subtitleListPath(itemId: number): string {
  return `${subtitlesBasePath}/${itemId}`;
}

/**
 * The WebVTT text of a track. `?v=<offsetMs>` is a cache buster: the offset
 * itself is applied by the backend from its own copy.
 */
export function subtitleUrl(
  itemId: number,
  trackId: number,
  offsetMs: number,
): string {
  return `${subtitlesBasePath}/${itemId}/${trackId}.vtt?v=${offsetMs}`;
}

/** Per-track offset control. */
export function subtitleOffsetPath(itemId: number, trackId: number): string {
  return `${subtitlesBasePath}/${itemId}/${trackId}/offset`;
}

/** "Search subtitles again": puts the item back in the worker's queue. */
export function subtitleRetryPath(itemId: number): string {
  return `${subtitlesBasePath}/${itemId}/retry`;
}

/** The activity log of one library item (T17), oldest → newest. */
export function itemEventsPath(itemId: number): string {
  return `/api/library/${itemId}/events`;
}

/** Delete a library item (media + subtitles + torrent + row), T15. */
export function libraryDeletePath(itemId: number): string {
  return `/api/library/${itemId}`;
}

/** User-editable settings (T15). */
export interface Settings {
  qualityProfile: QualityProfile;
  subtitleLanguages: string[];
  capabilityTier: 'auto' | 'gpu' | 'cpu';
  minFreeGb: number;
}

export interface StorageInfo {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  mediaBytes: number;
  torrentsBytes: number;
  minFreeGb: number;
  belowGuard: boolean;
}

export interface CapabilitiesInfo {
  tier: 'gpu' | 'cpu';
  hardwareTranscode: boolean;
  whisperDevice: 'cuda' | 'cpu' | 'unknown';
  tierSource: 'override' | 'auto';
}

export interface UpdateSettings {
  qualityProfile?: QualityProfile;
  subtitleLanguages?: string[];
  capabilityTier?: 'auto' | 'gpu' | 'cpu';
  minFreeGb?: number;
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

/**
 * The WebVTT text of a track with its stored offset applied, fetched by the
 * player itself and parsed there (T10f: the player owns the cue timing, so no
 * `<track>` element is involved). A `<track src>` that points at the server can
 * be answered from a browser cache that ignores the `?v=` buster (after Reset
 * the URL `?v=0` is one it already loaded), so the cue timing would not follow
 * the stored offset (L31).
 */
async function fetchSubtitleVtt(
  itemId: number,
  trackId: number,
  offsetMs: number,
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(subtitleUrl(itemId, trackId, offsetMs), {
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  if (!res.ok) {
    if (res.status === 401) expireSession();
    throw new ApiError(res.status, await readErrorCode(res));
  }
  return res.text();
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
  searchPeople: (term: string) => request<PeopleResults>(peoplePath(term)),
  movie: (tmdbId: number) => request<MovieDetails>(moviePath(tmdbId)),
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
  // `no-store`: the stored offset must always be the server's current one
  // (a cached list kept an old offset after Reset, L31).
  listSubtitles: (itemId: number) =>
    request<SubtitleTracks>(subtitleListPath(itemId), { cache: 'no-store' }),
  subtitleUrl,
  fetchSubtitleVtt,
  setSubtitleOffset: (itemId: number, trackId: number, offsetMs: number) =>
    request<{ offsetMs: number }>(subtitleOffsetPath(itemId, trackId), {
      method: 'PUT',
      body: JSON.stringify({ offsetMs }),
    }),
  retrySubtitles: (itemId: number) =>
    request<void>(subtitleRetryPath(itemId), { method: 'POST' }),
  // The activity log is polled, so a cached answer would freeze the view.
  itemEvents: (itemId: number) =>
    request<ItemEvents>(itemEventsPath(itemId), { cache: 'no-store' }),
  getSettings: () => request<Settings>(settingsPath),
  updateSettings: (body: UpdateSettings) =>
    request<void>(settingsPath, { method: 'PUT', body: JSON.stringify(body) }),
  storage: () => request<StorageInfo>(storagePath),
  capabilities: () => request<CapabilitiesInfo>(capabilitiesPath),
  deleteItem: (itemId: number) =>
    request<void>(libraryDeletePath(itemId), { method: 'DELETE' }),
};
