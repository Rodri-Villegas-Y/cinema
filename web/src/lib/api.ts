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
import type { ThemeId } from './themes';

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
  /** YouTube id of the main trailer; `null` when TMDB has none (S20). */
  trailerKey: string | null;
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
  | 'failed'
  /** In the library without a download yet (S6). */
  | 'not-downloaded';

export type SubtitleState =
  | 'pending'
  | 'searching'
  | 'syncing'
  | 'translating'
  | 'generating'
  | 'ready'
  | 'none'
  | 'failed';

/** Latest download measurement: live, or what an earlier try left (S2). */
export interface DownloadProgress {
  /** 0..1. */
  fraction: number;
  downloadedBytes: number;
  /** 0 while qBittorrent still fetches the metadata. */
  totalBytes: number;
  /** Seconds left; `null` when qBittorrent has no estimate. */
  etaSeconds: number | null;
  /**
   * Set when nothing is downloading right now: the release whose unfinished
   * data this measurement describes.
   */
  savedFrom?: string;
  /** Why a download is not moving: no peer sends data, or it is queued. */
  waiting?: 'peers' | 'queued';
}

/**
 * The better-version run in flight (S8). `null` on the item when there is
 * none. The item stays playable while this runs: it only swaps the file when
 * the new one is imported.
 */
export interface ItemUpgrade {
  state: 'searching' | 'downloading' | 'importing';
  /** Stored quality of the release being downloaded (`1080p WEB-DL H.264`). */
  quality: string | null;
  /** The same measurement the media bar uses, while it downloads. */
  progress: DownloadProgress | null;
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
  /** The better version's release name, `null` when there is none. */
  upgradeTitle?: string | null;
  downloadPath: string | null;
  filePath: string | null;
  mediaReadyAt: number | null;
  error: string | null;
  /** The user lists this movie belongs to (T2/S3); `[]` when in none. */
  listIds: number[];
  /** `null` when nothing was ever downloaded, or once it is complete (S2). */
  progress: DownloadProgress | null;
  /** The better-version download in flight (S8), `null` when there is none. */
  upgrade: ItemUpgrade | null;
  /**
   * Set when the movie left the library while some of its files were kept
   * (S7). Archived items are never listed; the listing endpoint only sends
   * live ones, so this is `null` there and set on the removal response.
   */
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/** One subtitle track as the remove dialog sees it (S7). */
export interface RemovalTrack {
  id: number;
  language: string;
  source: SubtitleTrack['source'];
  autoGenerated: boolean;
  /** `downloaded` = fetched from a source; `ai` = generated/transcribed. */
  kind: 'downloaded' | 'ai';
  sizeBytes: number | null;
}

/** What `GET /api/library/:itemId/removal` sends (S7). */
export interface RemovalPreview {
  /** `null` when the item has no video on disk. */
  video: { sizeBytes: number | null } | null;
  tracks: RemovalTrack[];
}

/** The groups the remove dialog lets the user select (S7). */
export interface RemovalSelection {
  deleteVideo: boolean;
  deleteDownloadedSubtitles: boolean;
  deleteAiSubtitles: boolean;
}

/** The outcome of a removal: an archived item survived (S7). */
export interface RemovalOutcome {
  archived: boolean;
  deletedVideo: boolean;
  deletedTrackIds: number[];
  keptTrackIds: number[];
}

export interface RemovalResponse {
  item: LibraryItem | null;
  removal: RemovalOutcome;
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

/**
 * One release of the advanced-download list (S1). Everything the picker shows
 * and nothing the browser must not have: no magnet, no Prowlarr url, no api
 * key — the backend resolves those from the chosen `id`.
 */
export interface ReleaseOption {
  /**
   * Opaque id of the release: its lowercase info hash. `null` when the
   * indexer sent none, which makes the release impossible to choose.
   */
  id: string | null;
  /** The release name, as the indexer reported it. */
  name: string;
  /**
   * The indexer the release came from (T1/S1), e.g. `YTS` or `The Pirate Bay`;
   * `null` when the payload carries none. Never the proxy url or a key.
   */
  indexer: string | null;
  resolution: string | null;
  source: string | null;
  codec: string | null;
  bitDepth: number | null;
  audio: string | null;
  /** Total size in bytes. */
  sizeBytes: number;
  seeders: number;
  leechers: number;
  /** Readable language labels read from the name (`Korean`, `Multi`…). */
  languages: string[];
  /** The release the automatic pick would download. */
  recommended: boolean;
  /** T2: the release the item's file on disk came from (`Current`). */
  current: boolean;
  /** False when the quality profile would never pick it by itself. */
  eligible: boolean;
  /** Why it is not eligible, or `null`. */
  rejectedReason: string | null;
  /** A release this movie was switched away from. */
  previous?: boolean;
  /** 0..1, how much of a previous release was downloaded. */
  fraction?: number;
}

/** `GET /api/library/releases?tmdbId=` (S1), best first. */
export interface ReleaseList {
  releases: ReleaseOption[];
}

export interface DownloadRequest {
  tmdbId: number;
  qualityProfile?: QualityProfile;
  /** S1: the release the user picked, from the `ReleaseOption` id. */
  releaseId?: string;
}

/** `selected` is absent when no release matched the quality profile. */
export interface DownloadAccepted {
  item: LibraryItem;
  selected?: ReleaseCandidate;
}

/** What `POST /api/library/:itemId/upgrade` answers (S8). */
export interface UpgradeAnswer {
  upgraded: boolean;
  /**
   * Why nothing was started: `no_better_release` | `upgrade_in_progress`.
   * (`release_not_found` and `already_current` are HTTP errors, not answers.)
   */
  reason?: 'no_better_release' | 'upgrade_in_progress';
  item: LibraryItem;
  /** The release the upgrade will download, when one was found. */
  selected?: ReleaseCandidate;
}

/** A movie the user marked watched, keyed by its TMDB id (S19). */
export interface WatchedEntry {
  tmdbId: number;
  /** Epoch ms of the first time it was marked. */
  watchedAt: number;
}

/** One aggregate row of the watched overview (S1/S4): distinct movies. */
export interface WatchedCount {
  name: string;
  count: number;
}

/** One watched movie with the metadata the shelf and lightbox show (S3). */
export interface WatchedFilm {
  tmdbId: number;
  /** Epoch ms of the mark; only used to group the shelf by month. */
  watchedAt: number;
  title: string;
  year: number | null;
  runtime: number | null;
  genres: string[];
  country: string | null;
  rating: number | null;
  posterPath: string | null;
  directors: string[];
  cast: string[];
}

/** `GET /api/library/watched/overview` (T1/S1): the watched shelf payload. */
export interface WatchedOverview {
  total: number;
  withMeta: number;
  minutes: number;
  genres: WatchedCount[];
  directors: WatchedCount[];
  actors: WatchedCount[];
  films: WatchedFilm[];
}

/** A user-defined list (S1): a named segment of the library. */
export interface UserList {
  id: number;
  name: string;
  /** Epoch ms of when the list was created. */
  createdAt: number;
}

/** One audio track Jellyfin reports for the movie's file (S2). */
export interface AudioTrack {
  /** Jellyfin stream index: what a renegotiation sends back. */
  index: number;
  /** ISO language code (`eng`, `spa`…); `null` when the file says nothing. */
  language: string | null;
  /** Human label from the backend (Jellyfin's title, else the language). */
  label: string;
  /** Codec (`aac`, `ac3`, `dts`…), lower-case; `''` when unknown. */
  codec: string;
  /** Channel count; `0` when unknown. */
  channels: number;
  /** Jellyfin's default audio stream for this file. */
  isDefault: boolean;
}

export interface PlaybackStream {
  /** Same-origin URL: a `/api/playback/.../file` direct stream or HLS. */
  streamUrl: string;
  /**
   * `direct` = the original file over HTTP Range (`<video src>`); `hls` =
   * Jellyfin's HLS through hls.js or the element's native HLS (T9d).
   */
  delivery: PlaybackDelivery;
  /** Every audio track of the file, in Jellyfin's order (S2, optional). */
  audioTracks?: AudioTrack[];
  /** The track this negotiation plays; `null` when the file has no audio. */
  selectedAudioIndex?: number | null;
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
/** S1: the releases the advanced-download picker lists. */
export const libraryReleasesPath = '/api/library/releases';
/** S1: the user's named library segments. */
export const listsPath = '/api/lists';
/** S19: the local watched marks, independent of the library rows. */
export const watchedPath = '/api/library/watched';
/** T2: the watched shelf aggregates and film metadata. */
export const watchedOverviewPath = `${watchedPath}/overview`;
export const subtitlesBasePath = '/api/subtitles';
export const settingsPath = '/api/settings';
export const storagePath = '/api/storage';
export const orphansPath = '/api/storage/orphans';
export const orphansCleanPath = '/api/storage/orphans/clean';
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
  libraryReleases: libraryReleasesPath,
  watched: watchedPath,
  watchedOverview: watchedOverviewPath,
  lists: listsPath,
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

/** S1: every release the indexers found for one movie, best first. */
export function releasesPath(tmdbId: number): string {
  return `${libraryReleasesPath}?tmdbId=${tmdbId}`;
}

/** Track list of one library item. */
export function subtitleListPath(itemId: number): string {
  return `${subtitlesBasePath}/${itemId}`;
}

/** What the remove dialog offers before the user decides (S7). */
export function removalPreviewPath(itemId: number): string {
  return `${libraryDeletePath(itemId)}/removal`;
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

/** Delete a library item (T15), or part of it (S7). */
export function libraryDeletePath(itemId: number): string {
  return `/api/library/${itemId}`;
}

/** S8: "look for a better version" of one playable item. */
export function upgradePath(itemId: number): string {
  return `${libraryDeletePath(itemId)}/upgrade`;
}

/** S19: the mark of one TMDB movie. */
export function watchedItemPath(tmdbId: number): string {
  return `${watchedPath}/${tmdbId}`;
}

/** S1: one list, for renaming or deleting it. */
export function listPath(listId: number): string {
  return `${listsPath}/${listId}`;
}

/** S3: the membership of one movie in one list. */
export function listItemPath(listId: number, itemId: number): string {
  return `${listPath(listId)}/items/${itemId}`;
}

/** User-editable settings (T15). */
export interface Settings {
  qualityProfile: QualityProfile;
  subtitleLanguages: string[];
  capabilityTier: 'auto' | 'gpu' | 'cpu';
  minFreeGb: number;
  /** Server-wide UI theme, applied on every device (T10, S1). */
  uiTheme: ThemeId;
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

/** A leftover under torrents/ that nothing needs. */
export interface OrphanEntry {
  name: string;
  bytes: number;
  /** A torrent nothing needs is still in qBittorrent with it. */
  active: boolean;
}

/** What `GET /api/storage/orphans` sends. */
export interface OrphanReport {
  orphans: OrphanEntry[];
  reclaimableBytes: number;
  /** Titles whose kept partial data could not be located. */
  unresolvedPartials: string[];
}

export interface CleanResult {
  deleted: string[];
  failed: string[];
  freedBytes: number;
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
  uiTheme?: ThemeId;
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
  /**
   * S1: the releases the advanced-download picker lists. `no-store`: the list
   * is a live indexer answer, and a cached one could offer a release the
   * backend no longer resolves.
   */
  releases: (tmdbId: number) =>
    request<ReleaseList>(releasesPath(tmdbId), { cache: 'no-store' }),
  requestDownload: (body: DownloadRequest) =>
    request<DownloadAccepted>(libraryRequestPath, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  startPlayback: (
    itemId: number,
    capabilities?: PlaybackCapabilities,
    audioStreamIndex?: number | null,
    forceHls = false,
  ) =>
    request<PlaybackStream>(playbackStartPath(itemId), {
      method: 'POST',
      // S2: a chosen audio stream is a new negotiation; without one the body
      // stays exactly what it was before the selector existed.
      body: JSON.stringify(
        audioStreamIndex === undefined || audioStreamIndex === null
          ? { capabilities: capabilities ?? {}, ...(forceHls ? { forceHls: true } : {}) }
          : { capabilities: capabilities ?? {}, audioStreamIndex, ...(forceHls ? { forceHls: true } : {}) },
      ),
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
  // `no-store`: the user confirms a deletion from this list.
  orphans: () => request<OrphanReport>(orphansPath, { cache: 'no-store' }),
  cleanOrphans: (names: string[]) =>
    request<CleanResult>(orphansCleanPath, {
      method: 'POST',
      body: JSON.stringify({ names }),
    }),
  capabilities: () => request<CapabilitiesInfo>(capabilitiesPath),
  /** S6: add a movie to the library without searching or downloading. */
  addToLibrary: (tmdbId: number) =>
    request<{ item: LibraryItem }>(libraryItemsPath, {
      method: 'POST',
      body: JSON.stringify({ tmdbId }),
    }),
  /** S7: what the remove dialog can delete and keep. */
  removalPreview: (itemId: number) =>
    request<{ preview: RemovalPreview }>(removalPreviewPath(itemId)),
  /**
   * S8: search for a strictly better release and download it while the
   * current file stays playable. `upgraded: false` is a normal answer.
   */
  /**
   * S8/T2: start the upgrade run of one item. Without `releaseId` it searches
   * for a strictly better release; with it the chosen release replaces the
   * current file, even at a lower resolution.
   */
  upgradeItem: (itemId: number, releaseId?: string) =>
    request<UpgradeAnswer>(upgradePath(itemId), {
      method: 'POST',
      ...(releaseId ? { body: JSON.stringify({ releaseId }) } : {}),
    }),
  /** S1: the user's lists, never cached (they change as Settings edits them). */
  lists: () => request<{ lists: UserList[] }>(listsPath, { cache: 'no-store' }),
  createList: (name: string) =>
    request<{ list: UserList }>(listsPath, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  renameList: (listId: number, name: string) =>
    request<{ list: UserList }>(listPath(listId), {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),
  /** Deleting a list keeps every movie (S5): memberships die, items stay. */
  deleteList: (listId: number) =>
    request<void>(listPath(listId), { method: 'DELETE' }),
  addToList: (listId: number, itemId: number) =>
    request<void>(listItemPath(listId, itemId), { method: 'PUT' }),
  removeFromList: (listId: number, itemId: number) =>
    request<void>(listItemPath(listId, itemId), { method: 'DELETE' }),
  /** S19: the TMDB ids marked watched (never cached: it is a live mark). */
  watchedIds: () =>
    request<{ tmdbIds: number[] }>(watchedPath, { cache: 'no-store' }),
  /** T2/S1: KPIs and films of the watched shelf (live aggregate). */
  watchedOverview: () =>
    request<WatchedOverview>(watchedOverviewPath, { cache: 'no-store' }),
  markWatched: (tmdbId: number) =>
    request<WatchedEntry>(watchedPath, {
      method: 'POST',
      body: JSON.stringify({ tmdbId }),
    }),
  unmarkWatched: (tmdbId: number) =>
    request<void>(watchedItemPath(tmdbId), { method: 'DELETE' }),
  /**
   * S7: remove an item, choosing what leaves the disk. Without `selection` the
   * backend deletes everything (T15) and answers `204`.
   */
  removeItem: (itemId: number, selection?: RemovalSelection) =>
    request<RemovalResponse | undefined>(libraryDeletePath(itemId), {
      method: 'DELETE',
      ...(selection ? { body: JSON.stringify(selection) } : {}),
    }),
};
