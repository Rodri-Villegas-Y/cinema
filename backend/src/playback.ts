/**
 * Playback service — Jellyfin negotiation and the same-origin HLS proxy.
 *
 * The browser reports what it can play (`capabilities`), the service turns
 * that into a Jellyfin DeviceProfile, asks `PlaybackInfo` what to stream and
 * hands the player a `/api/playback/...` URL. The proxy forwards to Jellyfin
 * with the API key appended server-side, so neither the key nor the Jellyfin
 * host ever reaches the client (see docs/ARCHITECTURE.md, "Playback
 * service").
 */

import type { DeviceProfile, Jellyfin } from './jellyfin.js';
import type { LibraryStore } from './library.js';

/** Same-origin prefix the player URL and the proxy routes share. */
const PROXY_PREFIX = '/api/playback';

/**
 * 120 Mbps: far above anything this app downloads, so Jellyfin prefers a
 * remux over a video transcode whenever only the container is the problem.
 */
const MAX_BITRATE = 120_000_000;

/** What the browser says it can play; both default to supported. */
export interface PlaybackCapabilities {
  /** HEVC Main/Main10. `false` → the profile asks for H.264. */
  hevc?: boolean;
  /** AC-3/E-AC-3 passthrough. `false` → AAC only. */
  ac3?: boolean;
}

/** A started playback: the URL the player loads with hls.js. */
export interface PlaybackStream {
  streamUrl: string;
}

/** One proxied upstream answer, ready to be sent to the browser. */
export interface ProxiedStream {
  status: number;
  headers: Record<string, string>;
  /** Playlists are rewritten as text; anything else is streamed untouched. */
  body: string | ReadableStream<Uint8Array> | null;
}

/** Anything that stops a stream from starting; `status` is its HTTP answer. */
export class PlaybackError extends Error {
  readonly status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = 'PlaybackError';
    this.status = status;
  }
}

export interface PlaybackOptions {
  library: LibraryStore;
  jellyfin: Jellyfin;
  /** Fast transcode dir inside Jellyfin; applied once before the 1st play. */
  transcodePath?: string;
  /** Non-fatal failures (settings could not be applied). */
  onWarning?: (message: string) => void;
}

export interface Playback {
  /** Negotiate a stream for a library item and return the proxied URL. */
  getStream(
    itemId: number,
    capabilities?: PlaybackCapabilities,
  ): Promise<PlaybackStream>;
  /** Forward one proxied request (playlist or segment) to Jellyfin. */
  proxy(itemId: number, rest: string, query: string): Promise<ProxiedStream>;
}

/** Audio codecs the profile allows. DTS/TrueHD are never listed. */
function audioCodecs(ac3: boolean): string {
  return ac3 ? 'aac,ac3,eac3' : 'aac';
}

/**
 * DeviceProfile for a browser target.
 *
 * The MKV container is deliberately absent: no browser plays it, so every MKV
 * release is remuxed to HLS (fMP4) with H.264/AAC left untouched. Codec
 * profiles cap H.264 at High 5.1 and HEVC at Main/Main10 5.1. The audio lists
 * keep DTS/TrueHD out of a remux — those become an audio-only transcode.
 */
export function buildDeviceProfile(
  capabilities: PlaybackCapabilities = {},
): DeviceProfile {
  const hevc = capabilities.hevc !== false;
  const video = hevc ? 'h264,hevc' : 'h264';
  const audio = audioCodecs(capabilities.ac3 !== false);

  const codecProfiles: Record<string, unknown>[] = [
    {
      Type: 'Video',
      Codec: 'h264',
      Conditions: [
        {
          Condition: 'EqualsAny',
          Property: 'VideoProfile',
          Value: 'high|main|baseline|constrained baseline',
          IsRequired: false,
        },
        {
          Condition: 'LessThanEqual',
          Property: 'VideoLevel',
          Value: '51',
          IsRequired: false,
        },
      ],
    },
  ];
  if (hevc) {
    codecProfiles.push({
      Type: 'Video',
      Codec: 'hevc',
      Conditions: [
        {
          Condition: 'EqualsAny',
          Property: 'VideoProfile',
          Value: 'main|main 10',
          IsRequired: false,
        },
        {
          Condition: 'LessThanEqual',
          Property: 'VideoLevel',
          Value: '153',
          IsRequired: false,
        },
      ],
    });
  }

  const hlsProfile = {
    Type: 'Video',
    VideoCodec: 'h264',
    AudioCodec: 'aac',
    Context: 'Streaming',
    Protocol: 'hls',
    MaxAudioChannels: '2',
    MinSegments: 1,
    BreakOnNonKeyFrames: true,
  };

  return {
    Name: 'Cinema web player',
    MaxStreamingBitrate: MAX_BITRATE,
    MaxStaticBitrate: MAX_BITRATE,
    DirectPlayProfiles: [
      {
        Container: 'mp4,m4v',
        Type: 'Video',
        VideoCodec: video,
        AudioCodec: audio,
      },
      { Container: 'hls', Type: 'Video', VideoCodec: video, AudioCodec: audio },
    ],
    TranscodingProfiles: [
      // `mp4` + `hls` is Jellyfin's fMP4 flavour; the TS variant is the
      // fallback for a browser that refuses fMP4.
      { Container: 'mp4', ...hlsProfile },
      { Container: 'ts', ...hlsProfile },
    ],
    CodecProfiles: codecProfiles,
    // The player renders subtitles itself from /api/subtitles (OFF, offset,
    // position over the picture). Declaring external delivery is what stops
    // Jellyfin from BURNING a sidecar .srt into the video: with the user's
    // default subtitle mode it picked one and, with no subtitle profile the
    // device accepts, chose `SubtitleMethod=Encode` — a second subtitle nothing
    // can hide plus a full video transcode. Verified live (L26): neither
    // `SubtitleStreamIndex=-1` in the body nor in the query changes that.
    SubtitleProfiles: [
      { Format: 'vtt', Method: 'External' },
      { Format: 'srt', Method: 'External' },
      { Format: 'ass', Method: 'External' },
    ],
  };
}

/** Path segments with empty, `.` and `..` entries dropped (no traversal). */
function safeSegments(value: string): string[] {
  return value
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** Drop Jellyfin's `/videos/{itemId}` prefix: the proxy rebuilds it. */
function dropVideoPrefix(segments: string[]): string[] {
  return segments[0]?.toLowerCase() === 'videos' ? segments.slice(2) : segments;
}

/** `true` when the query asks for an HLS transcode session. */
function isHls(query: string): boolean {
  return /transcodingprotocol=hls/i.test(query) || /master\.m3u8/i.test(query);
}

/** Query without any API key parameter; everything else stays verbatim. */
function stripApiKey(query: string): string {
  return query
    .split('&')
    .filter((param) => {
      if (!param) return false;
      const name = param.split('=')[0].toLowerCase();
      return name !== 'api_key' && name !== 'apikey';
    })
    .join('&');
}

/**
 * Split a Jellyfin stream URL into the child resource below
 * `/videos/{itemId}/` and its query, dropping the host and any `api_key`.
 */
function parseSourceUrl(
  raw: string,
  baseUrl: string,
): { child: string; query: string } {
  const cut = raw.indexOf('?');
  const sourcePath = cut === -1 ? raw : raw.slice(0, cut);
  const query = stripApiKey(cut === -1 ? '' : raw.slice(cut + 1));

  let relative = sourcePath.trim();
  if (relative.toLowerCase().startsWith(baseUrl.toLowerCase())) {
    relative = relative.slice(baseUrl.length);
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(relative)) {
    // An absolute URL on another origin: only its path can be proxied.
    relative = new URL(relative).pathname;
  }

  const child = dropVideoPrefix(safeSegments(relative)).join('/');
  if (child) return { child, query };
  // A source URL without a child resource still needs one to stream from.
  return { child: isHls(query) ? 'master.m3u8' : 'stream', query };
}

/**
 * Child resource of a proxied request. An empty path falls back to the same
 * default as a path-less Jellyfin URL, so `/stream?<session>` also works.
 */
function childPath(rest: string, query: string): string {
  const child = dropVideoPrefix(safeSegments(rest)).join('/');
  if (child) return child;
  if (!query) throw new PlaybackError('missing stream path', 404);
  return isHls(query) ? 'master.m3u8' : 'stream';
}

/**
 * Remove `api_key` parameters from playlist URLs. Two passes: the first drops
 * a leading parameter (keeping the separator), the second an only/trailing
 * one, so no dangling `?`/`&` is left behind.
 */
function withoutApiKeys(text: string): string {
  return text
    .replace(/([?&])api_?key=[^&\s"']*&/gi, '$1')
    .replace(/([?&])api_?key=[^&\s"']*/gi, '');
}

/**
 * Rewrite the absolute Jellyfin URLs a playlist may contain into proxy URLs,
 * so the player never leaves `/api/playback`, and drop the API key a playlist
 * may carry: the proxy appends it again server-side. Relative URIs already
 * resolve inside the proxy because the child path is preserved.
 */
export function rewritePlaylist(
  body: string,
  itemId: number,
  baseUrl: string,
): string {
  const prefix = `${PROXY_PREFIX}/${itemId}/stream`;
  const origin = baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return withoutApiKeys(
    body
      .replace(new RegExp(`${origin}/videos/[^/]+/`, 'gi'), `${prefix}/`)
      .replace(new RegExp(origin, 'gi'), prefix),
  );
}

export function createPlayback(options: PlaybackOptions): Playback {
  const { library, jellyfin } = options;
  /** `items.id → Jellyfin item id`, so segments never re-search Jellyfin. */
  const jellyfinIds = new Map<number, string>();

  async function jellyfinItemId(itemId: number): Promise<string> {
    const item = library.get(itemId);
    if (!item) {
      throw new PlaybackError(`item ${itemId} is not in the library`, 404);
    }
    const cached = jellyfinIds.get(itemId);
    if (cached) return cached;

    const found = await jellyfin.findMovieByTmdbId(item.tmdbId, item.title);
    if (!found) {
      throw new PlaybackError(`item ${itemId} is not in jellyfin`, 404);
    }
    jellyfinIds.set(itemId, found.id);
    return found.id;
  }

  // Best effort, once per process: a failure must never block playback.
  let settingsApplied = false;
  async function ensureSettings(): Promise<void> {
    if (settingsApplied || !options.transcodePath) return;
    try {
      await jellyfin.ensureStreamingSettings({
        transcodePath: options.transcodePath,
      });
      settingsApplied = true;
    } catch (error) {
      options.onWarning?.(
        `could not apply jellyfin streaming settings: ${String(error)}`,
      );
    }
  }

  return {
    async getStream(itemId, capabilities = {}) {
      await ensureSettings();
      const id = await jellyfinItemId(itemId);
      const source = await jellyfin.playbackInfo(
        id,
        buildDeviceProfile(capabilities),
      );
      // A transcode URL wins: it already carries the negotiated session.
      const raw = source.transcodingUrl.trim() || source.directStreamUrl.trim();
      if (!raw) throw new PlaybackError(`jellyfin has no stream for ${id}`);

      const { child, query } = parseSourceUrl(raw, jellyfin.baseUrl);
      const url = `${PROXY_PREFIX}/${itemId}/stream/${child}`;
      return { streamUrl: query ? `${url}?${query}` : url };
    },

    async proxy(itemId, rest, query) {
      const id = await jellyfinItemId(itemId);
      const safeQuery = stripApiKey(query);
      const child = childPath(rest, safeQuery);
      // The browser may replay a URL with an api_key: never trust it.
      const response = await jellyfin.openVideo(id, child, safeQuery);

      const status = response.status;
      // 401 also means "wrong key", which the browser must not learn.
      if (status === 401 || status === 404) {
        throw new PlaybackError(`jellyfin answered ${status}`, 404);
      }
      if (!response.ok) {
        throw new PlaybackError(`jellyfin answered ${status}`);
      }

      const contentType =
        response.headers.get('content-type') ?? 'application/octet-stream';
      const headers: Record<string, string> = { 'content-type': contentType };
      for (const name of ['accept-ranges', 'content-range', 'cache-control']) {
        const value = response.headers.get(name);
        if (value) headers[name] = value;
      }

      if (/mpegurl/i.test(contentType)) {
        // Rewriting changes the length, so only the text body goes through
        // for playlists.
        const playlist = await response.text();
        return {
          status,
          headers,
          body: rewritePlaylist(playlist, itemId, jellyfin.baseUrl),
        };
      }

      const length = response.headers.get('content-length');
      if (length) headers['content-length'] = length;
      return { status, headers, body: response.body };
    },
  };
}
