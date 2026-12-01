/**
 * Jellyfin API client — library refresh, item lookup, playback negotiation
 * and the raw media GET the HLS proxy streams through.
 *
 * Jellyfin authenticates with an API key sent both as the classic
 * `MediaBrowser` authorization header and as `X-Emby-Token` (either is
 * accepted; sending both is harmless). Media URLs additionally carry
 * `api_key`, which `openVideo` appends so no caller has to handle the key.
 *
 * `fetch` is injectable so tests never need a live Jellyfin.
 */

export type JellyfinFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export interface JellyfinOptions {
  /** Base URL, e.g. `http://jellyfin:8096` (trailing slashes ignored). */
  baseUrl: string;
  apiKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: JellyfinFetch;
}

/** An item Jellyfin reported in a library query. */
export interface JellyfinMovie {
  id: string;
  name: string;
  /** `ProviderIds.Tmdb` as reported by Jellyfin (string, maybe empty). */
  tmdbId: string;
}

/**
 * A Jellyfin `DeviceProfile`: the JSON document that tells Jellyfin what the
 * client can play, so it decides between direct play, remux and transcode.
 * Its shape belongs to Jellyfin, not to us.
 */
export type DeviceProfile = Record<string, unknown>;

/** Stream URLs (`MediaSources[0]`) of a `PlaybackInfo` answer. */
export interface PlaybackSource {
  /** Relative HLS URL, e.g. `/videos/{id}/master.m3u8?...`; `''` if absent. */
  transcodingUrl: string;
  /** Relative direct stream URL, e.g. `/videos/{id}/stream?...`. */
  directStreamUrl: string;
}

/** Non-2xx answer from Jellyfin; `status` is its HTTP status. */
export class JellyfinError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'JellyfinError';
    this.status = status;
  }
}

/** Jellyfin is not configured (no API key); the caller decides what to do. */
export class JellyfinUnavailableError extends Error {
  constructor(message = 'JELLYFIN_API_KEY is not set') {
    super(message);
    this.name = 'JellyfinUnavailableError';
  }
}

/** Encoding settings Cinema needs for fast HLS starts. */
export interface StreamingSettings {
  /**
   * Directory for HLS segments inside the Jellyfin container. It must be on
   * fast local storage: on a Docker Desktop (Windows/macOS) bind mount, cold
   * starts took ~16 s instead of ~0.3 s (L21).
   */
  transcodePath: string;
}

export interface Jellyfin {
  /** Base URL without a trailing slash (proxied playlists are rewritten). */
  readonly baseUrl: string;
  /**
   * Make Jellyfin's encoding settings match `settings` (idempotent: only
   * POSTs when something differs). Enables throttling so a remux does not
   * write the whole film per play, and disables segment deletion: measured
   * live, it added ~2 s to the first segment and ~1 s to the next ones (L21).
   */
  ensureStreamingSettings(settings: StreamingSettings): Promise<boolean>;
  /** Ask Jellyfin to scan its libraries; resolves on 2xx. */
  refreshLibrary(): Promise<void>;
  /**
   * Find the library item whose `ProviderIds.Tmdb` matches `tmdbId`.
   *
   * Jellyfin items carry no TMDB filter that is reliable across versions, so
   * the search is by title and the provider id is matched on the response.
   */
  findMovieByTmdbId(
    tmdbId: number,
    title: string,
  ): Promise<JellyfinMovie | null>;
  /**
   * `POST /Items/{id}/PlaybackInfo` with a DeviceProfile; returns the stream
   * URLs of the first media source (empty strings when it has none).
   */
  playbackInfo(
    itemId: string,
    deviceProfile: DeviceProfile,
  ): Promise<PlaybackSource>;
  /**
   * Raw media GET under `/videos/{itemId}/` for the HLS proxy: same auth
   * headers plus `api_key` appended to the query, and the upstream status is
   * returned untouched so the caller can map it. Nothing is parsed here, the
   * body is streamed by the caller.
   */
  openVideo(itemId: string, child: string, query: string): Promise<Response>;
}

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === 'object' && value !== null ? (value as Json) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** `ProviderIds.Tmdb`, tolerating an absent or lower-cased payload key. */
function providerTmdb(item: Json): string {
  const ids = asRecord(item.ProviderIds ?? item.providerIds);
  return asString(ids.Tmdb ?? ids.tmdb);
}

export function createJellyfin(options: JellyfinOptions): Jellyfin {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const apiKey = (options.apiKey ?? '').trim();
  const doFetch: JellyfinFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));

  // Jellyfin 10.11+/12 accepts only the MediaBrowser Authorization header;
  // `X-Emby-Token` and `?api_key=` are rejected with 401.
  function headers(): Record<string, string> {
    return { Authorization: `MediaBrowser Token="${apiKey}"` };
  }

  async function request(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    if (!apiKey) throw new JellyfinUnavailableError();
    const res = await doFetch(`${baseUrl}${path}`, {
      ...init,
      headers: { ...headers(), ...(init.headers as Record<string, string>) },
    });
    if (!res.ok) {
      throw new JellyfinError(
        `jellyfin request failed: ${res.status}`,
        res.status,
      );
    }
    return res;
  }

  // Jellyfin 12 rejects PlaybackInfo without a UserId (400). Use the first
  // administrator (or first user) and cache it for the process lifetime.
  let userId: string | null = null;
  async function resolveUserId(): Promise<string> {
    if (userId) return userId;
    const res = await request('/Users');
    const users = await res.json();
    const list = Array.isArray(users) ? users.map(asRecord) : [];
    const admin = list.find(
      (user) => asRecord(user.Policy).IsAdministrator === true,
    );
    const chosen = asString((admin ?? list[0] ?? {}).Id);
    if (!chosen) throw new JellyfinError('jellyfin has no users', 503);
    userId = chosen;
    return userId;
  }

  return {
    baseUrl,

    async ensureStreamingSettings(settings): Promise<boolean> {
      const res = await request('/System/Configuration/encoding');
      const current = asRecord(await res.json());
      const wanted: Record<string, unknown> = {
        TranscodingTempPath: settings.transcodePath,
        EnableThrottling: true,
        EnableSegmentDeletion: false,
      };
      const differs = Object.entries(wanted).some(
        ([key, value]) => current[key] !== value,
      );
      if (!differs) return false;
      await request('/System/Configuration/encoding', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...current, ...wanted }),
      });
      return true;
    },

    async refreshLibrary(): Promise<void> {
      await request('/Library/Refresh', { method: 'POST' });
    },

    async findMovieByTmdbId(
      tmdbId: number,
      title: string,
    ): Promise<JellyfinMovie | null> {
      const query = new URLSearchParams({
        recursive: 'true',
        includeItemTypes: 'Movie',
        fields: 'ProviderIds',
        searchTerm: title,
      });
      const res = await request(`/Items?${query.toString()}`);
      const body = asRecord(await res.json());
      const items = Array.isArray(body.Items) ? body.Items : [];
      const wanted = String(tmdbId);
      for (const raw of items) {
        const item = asRecord(raw);
        if (providerTmdb(item) !== wanted) continue;
        return {
          id: asString(item.Id ?? item.id),
          name: asString(item.Name ?? item.name),
          tmdbId: wanted,
        };
      }
      return null;
    },

    async playbackInfo(
      itemId: string,
      deviceProfile: DeviceProfile,
    ): Promise<PlaybackSource> {
      const res = await request(
        `/Items/${encodeURIComponent(itemId)}/PlaybackInfo`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          // Always negotiate HLS: direct play would return a progressive URL
          // the proxy and player do not use. Stream copy keeps compatible
          // codecs untouched (remux, not transcode).
          body: JSON.stringify({
            UserId: await resolveUserId(),
            DeviceProfile: deviceProfile,
            EnableDirectPlay: false,
            EnableDirectStream: false,
            EnableTranscoding: true,
            AllowVideoStreamCopy: true,
            AllowAudioStreamCopy: true,
            // The player renders subtitles itself from /api/subtitles (OFF,
            // offset, position). Left alone, Jellyfin selects a sidecar .srt
            // from the user's settings and BURNS it into the picture: a
            // second subtitle nothing can hide and a forced video transcode.
            SubtitleStreamIndex: -1,
            AlwaysBurnInSubtitleWhenTranscoding: false,
          }),
        },
      );
      const body = asRecord(await res.json());
      const sources = Array.isArray(body.MediaSources) ? body.MediaSources : [];
      const source = asRecord(sources[0]);
      return {
        transcodingUrl: asString(
          source.TranscodingUrl ?? source.transcodingUrl,
        ),
        directStreamUrl: asString(
          source.DirectStreamUrl ?? source.directStreamUrl,
        ),
      };
    },

    async openVideo(
      itemId: string,
      child: string,
      query: string,
    ): Promise<Response> {
      if (!apiKey) throw new JellyfinUnavailableError();
      const search = query ? `?${query}` : '';
      const path = `/videos/${encodeURIComponent(itemId)}/${child}${search}`;
      return doFetch(`${baseUrl}${path}`, { headers: headers() });
    },
  };
}
