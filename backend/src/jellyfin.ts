/**
 * Jellyfin API client — library refresh, item lookup, playback negotiation
 * and the raw media GETs the proxy streams through.
 *
 * Jellyfin 12 authenticates with the API key in the `MediaBrowser`
 * authorization header only (`?api_key=` is rejected with 401), so every
 * request here carries that header and no URL ever contains the key.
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

/** One audio stream of `MediaSources[0]`, as Jellyfin lists it (S2). */
export interface JellyfinAudioStream {
  /** `Index`: the value `AudioStreamIndex` expects. */
  index: number;
  /** ISO language code Jellyfin reports (`eng`, `spa`, …); `''` if none. */
  language: string;
  /** `Title`, when Jellyfin has one. */
  title: string;
  /** `DisplayTitle`, the human label Jellyfin composes. */
  displayTitle: string;
  /** Codec (`aac`, `ac3`, `dts`, …); `''` if none. */
  codec: string;
  /** Channel count; `0` when Jellyfin does not say. */
  channels: number;
  /** Jellyfin's default audio stream for this source. */
  isDefault: boolean;
}

/** Stream URLs (`MediaSources[0]`) of a `PlaybackInfo` answer. */
export interface PlaybackSource {
  /** Relative HLS URL, e.g. `/videos/{id}/master.m3u8?...`; `''` if absent. */
  transcodingUrl: string;
  /** Relative direct stream URL, e.g. `/videos/{id}/stream?...`. */
  directStreamUrl: string;
  /**
   * `MediaSources[0].Container`, e.g. `"mov,mp4,m4a,3gp,3g2,mj2"` for an MP4
   * or `"mkv"`.
   */
  container: string;
  /** `MediaSources[0].Id`: the media source a static stream must name. */
  mediaSourceId: string;
  /** Codec of the first video stream (`h264`, `hevc`, …); `''` if none. */
  videoCodec: string;
  /** Bit depth of the first video stream; `0` when Jellyfin does not say. */
  videoBitDepth: number;
  /** Profile of the first video stream (`High`, `Main 10`, …); `''` if none. */
  videoProfile: string;
  /** Codec of the first audio stream (`aac`, `ac3`, `dts`, …); `''` if none. */
  audioCodec: string;
  /**
   * Every audio stream of the source, in Jellyfin's order (S2): the audio
   * track selector lists them, and `AudioStreamIndex` selects one.
   */
  audioStreams: JellyfinAudioStream[];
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
   * True when a playback session is currently transcoding (a video or audio
   * re-encode). The subtitle worker yields the GPU to it while it is active
   * (T14). Direct play and remux leave `TranscodeInfo.TranscodeReasons`
   * empty, so the common MP4 path never reports a transcode.
   */
  transcodeActive(): Promise<boolean>;
  /**
   * Find the library item whose `ProviderIds.Tmdb` matches `tmdbId`.
   *
   * Jellyfin items carry no TMDB filter that is reliable across versions, so
   * the library's movies are listed with their ProviderIds and matched
   * locally. `title` is accepted for compatibility but unused: Jellyfin's own
   * movie name can differ from the app's TMDB title (L53).
   */
  findMovieByTmdbId(
    tmdbId: number,
    title: string,
  ): Promise<JellyfinMovie | null>;
  /**
   * `POST /Items/{id}/PlaybackInfo` with a DeviceProfile; returns the stream
   * URLs of the first media source (empty strings when it has none).
   *
   * `audioStreamIndex` is Jellyfin's own `AudioStreamIndex`: when given, the
   * negotiation puts that audio stream into the HLS session it returns (S2).
   * Jellyfin ignores it unless the media source is named too, so a choice
   * costs a second request once the first one has told the source id.
   */
  playbackInfo(
    itemId: string,
    deviceProfile: DeviceProfile,
    audioStreamIndex?: number,
  ): Promise<PlaybackSource>;
  /**
   * Raw media GET under `/videos/{itemId}/` for the HLS proxy: same auth
   * headers plus `api_key` appended to the query, and the upstream status is
   * returned untouched so the caller can map it. Nothing is parsed here, the
   * body is streamed by the caller.
   */
  openVideo(itemId: string, child: string, query: string): Promise<Response>;
  /**
   * The original file as it sits on disk: `GET /Videos/{id}/stream` with
   * `static=true`, the media source id and the browser's own `Range` header,
   * so Jellyfin answers 206 with just those bytes. Used for direct playback
   * (T9d): no ffmpeg, so the media timeline is the file's own.
   *
   * The upstream status comes back untouched (200/206/416/…) for the caller
   * to map, and `signal` aborts the request when the browser disconnects.
   */
  openStaticStream(
    itemId: string,
    mediaSourceId: string,
    options?: { range?: string; signal?: AbortSignal },
  ): Promise<Response>;
}

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === 'object' && value !== null ? (value as Json) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** `MediaStream.Type` as a lower-case name, tolerating the numeric enum. */
function streamType(stream: Json): string {
  const raw = stream.Type ?? stream.type;
  if (raw === 0) return 'video';
  if (raw === 1) return 'audio';
  return asString(raw).toLowerCase();
}

/** The first stream of `kind` (`video`, `audio`, …); `{}` when there is none. */
function firstStream(source: Json, kind: string): Json {
  const streams = Array.isArray(source.MediaStreams)
    ? source.MediaStreams.map(asRecord)
    : [];
  return streams.find((stream) => streamType(stream) === kind) ?? {};
}

/** Every stream of `kind`, in Jellyfin's order. */
function streamsOf(source: Json, kind: string): Json[] {
  const streams = Array.isArray(source.MediaStreams)
    ? source.MediaStreams.map(asRecord)
    : [];
  return streams.filter((stream) => streamType(stream) === kind);
}

/** A boolean Jellyfin may send under either casing; `false` otherwise. */
function asBoolean(value: unknown): boolean {
  return value === true || value === 'true';
}

/**
 * `MediaStreams[i].Index`, the number `AudioStreamIndex` accepts. Tolerates a
 * numeric string and falls back to the stream's position in the list.
 */
function streamIndex(stream: Json, position: number): number {
  const raw = stream.Index ?? stream.index;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    return Number.parseInt(raw.trim(), 10);
  }
  return position;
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

    async transcodeActive(): Promise<boolean> {
      const res = await request('/Sessions');
      const body: unknown = await res.json();
      const sessions = Array.isArray(body) ? body.map(asRecord) : [];
      return sessions.some((session) => {
        // Jellyfin puts the transcode info at the SESSION level
        // (`TranscodingInfo`, a sibling of `PlayState`), not under `PlayState`.
        // `PlayState.PlayMethod` also names the delivery: DirectPlay,
        // DirectStream (remux) or Transcode.
        const playState = asRecord(session.PlayState ?? session.playState);
        if (
          asString(playState.PlayMethod ?? playState.playMethod).toLowerCase() ===
          'transcode'
        ) {
          return true;
        }
        const transcode = asRecord(
          session.TranscodingInfo ?? session.transcodingInfo,
        );
        const reasons = (
          transcode.TranscodeReasons ?? transcode.transcodeReasons
        ) as unknown;
        return Array.isArray(reasons) && reasons.length > 0;
      });
    },

    async findMovieByTmdbId(
      tmdbId: number,
      title: string,
    ): Promise<JellyfinMovie | null> {
      // No `searchTerm`: Jellyfin names a movie from its own metadata
      // language ("Dollhouse"), while `title` is TMDB's es-ES title ("Las
      // malditas (Dollhouse)"), so a title search found nothing and playback
      // answered not_found for a perfectly imported movie (L53). The
      // provider id is the reliable key; the library is a home library, so
      // listing it with ProviderIds and matching locally is cheap.
      void title;
      const query = new URLSearchParams({
        recursive: 'true',
        includeItemTypes: 'Movie',
        fields: 'ProviderIds',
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
      audioStreamIndex?: number,
    ): Promise<PlaybackSource> {
      const ask = async (mediaSourceId?: string): Promise<Json> => {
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
              // Only when a track was chosen: an absent key keeps the request
              // byte-identical to the one before the selector existed (S2).
              ...(audioStreamIndex === undefined
                ? {}
                : { AudioStreamIndex: audioStreamIndex }),
              ...(mediaSourceId ? { MediaSourceId: mediaSourceId } : {}),
            }),
          },
        );
        const body = asRecord(await res.json());
        const sources = Array.isArray(body.MediaSources)
          ? body.MediaSources
          : [];
        return asRecord(sources[0]);
      };

      let source = await ask();
      const sourceId = asString(source.Id ?? source.id);
      // Without `MediaSourceId` Jellyfin 12 answers the default track, whatever
      // index was asked: ask again, now that the source is known.
      if (
        sourceId &&
        audioStreamIndex !== undefined &&
        streamsOf(source, 'audio').some(
          (stream, position) =>
            streamIndex(stream, position) === audioStreamIndex,
        )
      ) {
        source = await ask(sourceId);
      }
      // The delivery decision (direct file vs HLS) needs the container and the
      // default streams, so they come back with the URLs (T9d).
      const video = firstStream(source, 'video');
      const audio = firstStream(source, 'audio');
      return {
        transcodingUrl: asString(
          source.TranscodingUrl ?? source.transcodingUrl,
        ),
        directStreamUrl: asString(
          source.DirectStreamUrl ?? source.directStreamUrl,
        ),
        container: asString(source.Container ?? source.container),
        mediaSourceId: asString(source.Id ?? source.id),
        videoCodec: asString(video.Codec ?? video.codec),
        videoBitDepth: asNumber(video.BitDepth ?? video.bitDepth),
        videoProfile: asString(video.Profile ?? video.profile),
        audioCodec: asString(audio.Codec ?? audio.codec),
        // Every audio stream, not just the default: the player lists them and
        // can renegotiate for another one (S2).
        audioStreams: streamsOf(source, 'audio').map((stream, position) => ({
          index: streamIndex(stream, position),
          language: asString(stream.Language ?? stream.language),
          title: asString(stream.Title ?? stream.title),
          displayTitle: asString(stream.DisplayTitle ?? stream.displayTitle),
          codec: asString(stream.Codec ?? stream.codec),
          channels: asNumber(stream.Channels ?? stream.channels),
          isDefault: asBoolean(stream.IsDefault ?? stream.isDefault),
        })),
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

    async openStaticStream(itemId, mediaSourceId, options = {}) {
      if (!apiKey) throw new JellyfinUnavailableError();
      const query = new URLSearchParams({ static: 'true' });
      if (mediaSourceId) query.set('mediaSourceId', mediaSourceId);
      const initWith: RequestInit = {
        headers: {
          ...headers(),
          ...(options.range ? { Range: options.range } : {}),
        },
      };
      if (options.signal) initWith.signal = options.signal;
      // The original file, byte for byte: no transcode session, no api_key
      // in the query (Jellyfin 12 rejects it).
      const path = `/Videos/${encodeURIComponent(itemId)}/stream`;
      return doFetch(`${baseUrl}${path}?${query.toString()}`, initWith);
    },
  };
}
