/**
 * Playback service — Jellyfin negotiation, the same-origin HLS proxy and the
 * direct (progressive) file stream.
 *
 * The browser reports what it can play (`capabilities`), the service turns
 * that into a Jellyfin DeviceProfile, asks `PlaybackInfo` what to stream and
 * hands the player a `/api/playback/...` URL. The proxy forwards to Jellyfin
 * with the API key server-side, so neither the key nor the Jellyfin host ever
 * reaches the client (see docs/ARCHITECTURE.md, "Playback service").
 *
 * A file the browser can play as it is (MP4/M4V H.264/AAC, `chooseDelivery`)
 * is served as the ORIGINAL file with HTTP Range: `video.currentTime` is then
 * the file's own time, so subtitles line up by definition and a seek costs one
 * Range request instead of an HLS re-base (T9d, L32/L33). HLS stays for
 * everything else — the path T9 built.
 */

import type { DeviceProfile, Jellyfin, JellyfinAudioStream } from './jellyfin.js';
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

/** How the player is fed: the original file, or Jellyfin's HLS. */
export type Delivery = 'direct' | 'hls';

/** One audio track Jellyfin offers for the media source (S2). */
export interface AudioTrack {
  /** Jellyfin stream index: the value a renegotiation sends back. */
  index: number;
  /** ISO language code as Jellyfin reports it; `null` when it says nothing. */
  language: string | null;
  /** Human label (Jellyfin's title or the language name), never a path. */
  label: string;
  /** Codec (`aac`, `ac3`, `dts`, …); `''` when Jellyfin does not say. */
  codec: string;
  /** Channel count; `0` when Jellyfin does not say. */
  channels: number;
  /** Jellyfin's default audio stream for this source. */
  isDefault: boolean;
}

/** A started playback: the URL the player loads and how to play it. */
export interface PlaybackStream {
  streamUrl: string;
  /**
   * `direct` = progressive original file (`<video src>`, HTTP Range); `hls` =
   * hls.js/native HLS through the proxy. Same-origin either way.
   */
  delivery: Delivery;
  /** Every audio track of the file, in Jellyfin's order (S2). */
  audioTracks: AudioTrack[];
  /** The track this negotiation plays; `null` when the file has no audio. */
  selectedAudioIndex: number | null;
}

/** The `MediaSources[0]` facts the delivery decision reads. */
export interface DeliverySource {
  /** Jellyfin `Container`, e.g. `"mov,mp4,m4a,3gp,3g2,mj2"` or `"mkv"`. */
  container: string;
  /** `MediaSources[0].Id`; a static stream cannot be opened without it. */
  mediaSourceId: string;
  /** Codec of the default video stream (`h264`, `hevc`, …). */
  videoCodec: string;
  /** Bit depth of the default video stream (0 = unknown). */
  videoBitDepth: number;
  /** Profile of the default video stream (`High`, `High 10`, …). */
  videoProfile: string;
  /** Codec of the default audio stream (`aac`, `ac3`, `dts`, …). */
  audioCodec: string;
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
  /**
   * Negotiate a stream for a library item and return the proxied URL.
   *
   * `audioStreamIndex` is one of the indexes of the returned `audioTracks`: a
   * renegotiation that makes the HLS session carry that audio stream (S2).
   */
  getStream(
    itemId: number,
    capabilities?: PlaybackCapabilities,
    audioStreamIndex?: number,
    forceHls?: boolean,
  ): Promise<PlaybackStream>;
  /** Forward one proxied request (playlist or segment) to Jellyfin. */
  proxy(itemId: number, rest: string, query: string): Promise<ProxiedStream>;
  /**
   * The original file of a direct-delivery item, with the browser's `Range`
   * forwarded. `signal` aborts the upstream request when the client goes away.
   */
  openFile(
    itemId: number,
    range?: string,
    signal?: AbortSignal,
  ): Promise<ProxiedStream>;
}

/** Containers the browser plays as they are (ffmpeg's MP4 format aliases). */
const DIRECT_CONTAINERS = new Set(['mp4', 'm4v', 'mov']);
/** Audio codecs every browser target plays from an MP4. */
const DIRECT_AUDIO = new Set(['aac', 'mp3']);
/** Audio codecs that are only direct when the browser claims them. */
const CLAIMED_AUDIO = new Set(['ac3', 'eac3']);

/**
 * Direct play or HLS for one Jellyfin media source (T9d).
 *
 * The user's library is MP4 H.264/AAC (YTS), which the TV browser plays
 * natively. Streaming that as the original file makes `currentTime` the file's
 * own time — subtitles align by definition and a seek is one Range request —
 * whereas Jellyfin's MP4 stream copy drifted from its 6 s playlist and made
 * hls.js re-base the timeline by large, changing offsets after seeks (L32).
 *
 * Everything this function cannot vouch for goes to HLS, where Jellyfin remuxes
 * or transcodes (and where MKV gets accurate playlists from Matroska cues):
 * a container the browser cannot demux, a codec it may not decode, and the
 * H.264 High 10 profile (Hi10P) that cameras and TVs commonly refuse.
 */
export function chooseDelivery(
  source: DeliverySource,
  capabilities: PlaybackCapabilities = {},
): Delivery {
  const containers = source.container
    .toLowerCase()
    .split(',')
    .map((token) => token.trim());
  if (!containers.some((token) => DIRECT_CONTAINERS.has(token))) return 'hls';
  // Without a media source id the static stream URL cannot be built.
  if (!source.mediaSourceId.trim()) return 'hls';

  const video = source.videoCodec.trim().toLowerCase();
  const videoProfile = source.videoProfile.trim().toLowerCase();
  if (video === 'h264') {
    // Hi10P: many decoders claim H.264 and then fail on 10-bit.
    if (source.videoBitDepth > 8) return 'hls';
    if (videoProfile.includes('10')) return 'hls';
  } else if (video === 'hevc') {
    // HEVC Main10 is fine when the browser reports HEVC at all (Tizen does).
    if (capabilities.hevc === false) return 'hls';
  } else {
    // No video stream, or one no browser plays from an MP4 (VP9, AV1…).
    return 'hls';
  }

  const audio = source.audioCodec.trim().toLowerCase();
  if (DIRECT_AUDIO.has(audio)) return 'direct';
  if (CLAIMED_AUDIO.has(audio) && capabilities.ac3 !== false) return 'direct';
  return 'hls';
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

/** Home-media language codes (2- and 3-letter) → readable names. */
const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  eng: 'English',
  es: 'Spanish',
  spa: 'Spanish',
  pt: 'Portuguese',
  por: 'Portuguese',
  fr: 'French',
  fre: 'French',
  fra: 'French',
  de: 'German',
  ger: 'German',
  deu: 'German',
  it: 'Italian',
  ita: 'Italian',
  ja: 'Japanese',
  jpn: 'Japanese',
  ko: 'Korean',
  kor: 'Korean',
  zh: 'Chinese',
  chi: 'Chinese',
  zho: 'Chinese',
  ru: 'Russian',
  rus: 'Russian',
  hi: 'Hindi',
  hin: 'Hindi',
  ar: 'Arabic',
  ara: 'Arabic',
  nl: 'Dutch',
  dut: 'Dutch',
  nld: 'Dutch',
  pl: 'Polish',
  pol: 'Polish',
  tr: 'Turkish',
  tur: 'Turkish',
  sv: 'Swedish',
  swe: 'Swedish',
  no: 'Norwegian',
  nor: 'Norwegian',
  da: 'Danish',
  dan: 'Danish',
  fi: 'Finnish',
  fin: 'Finnish',
  cs: 'Czech',
  cze: 'Czech',
  ces: 'Czech',
  el: 'Greek',
  gre: 'Greek',
  ell: 'Greek',
  he: 'Hebrew',
  heb: 'Hebrew',
  hu: 'Hungarian',
  hun: 'Hungarian',
  id: 'Indonesian',
  ind: 'Indonesian',
  th: 'Thai',
  tha: 'Thai',
  uk: 'Ukrainian',
  ukr: 'Ukrainian',
  vi: 'Vietnamese',
  vie: 'Vietnamese',
  ro: 'Romanian',
  rum: 'Romanian',
  ron: 'Romanian',
  bg: 'Bulgarian',
  bul: 'Bulgarian',
  fa: 'Persian',
  per: 'Persian',
  fas: 'Persian',
  ms: 'Malay',
  may: 'Malay',
  msa: 'Malay',
  tl: 'Tagalog',
  tgl: 'Tagalog',
  ca: 'Catalan',
  cat: 'Catalan',
  hr: 'Croatian',
  hrv: 'Croatian',
  sr: 'Serbian',
  srp: 'Serbian',
  sk: 'Slovak',
  slo: 'Slovak',
  slk: 'Slovak',
  sl: 'Slovenian',
  slv: 'Slovenian',
  et: 'Estonian',
  est: 'Estonian',
  lv: 'Latvian',
  lav: 'Latvian',
  lt: 'Lithuanian',
  lit: 'Lithuanian',
};

/** Readable name of a language code (`kor`, `ko`, `pt-BR`); `null` if unknown. */
export function languageName(code: string | null | undefined): string | null {
  const base = (code ?? '').trim().toLowerCase().split(/[-_]/)[0];
  if (!base) return null;
  return LANGUAGE_NAMES[base] ?? null;
}

/**
 * A label is a human name, never a path: no separators, no drive letter and no
 * URL. Jellyfin's titles are human, but the backend must never echo a path a
 * misconfigured library reports (T17 rule).
 */
function looksLikePath(value: string): boolean {
  return (
    value.includes('/') ||
    value.includes('\\') ||
    /^[a-z]:/i.test(value) ||
    value.includes('://')
  );
}

/** Jellyfin's own labels, best first; then the language name, then a number. */
function audioLabel(
  stream: JellyfinAudioStream,
  language: string | null,
): string {
  for (const candidate of [stream.displayTitle, stream.title]) {
    const value = candidate.trim();
    if (value && !looksLikePath(value)) return value;
  }
  return languageName(language) ?? `Track ${stream.index}`;
}

/** The audio track list the player shows, mapped from Jellyfin's streams. */
export function audioTrackList(
  streams: readonly JellyfinAudioStream[] | undefined,
): AudioTrack[] {
  return (streams ?? []).map((stream) => {
    const language = stream.language.trim() || null;
    return {
      index: stream.index,
      language,
      label: audioLabel(stream, language),
      codec: stream.codec.trim().toLowerCase(),
      channels: stream.channels > 0 ? stream.channels : 0,
      isDefault: stream.isDefault === true,
    };
  });
}

/**
 * The track a negotiation without a choice plays: Jellyfin's default stream,
 * else the first one, else nothing (the file has no audio stream at all).
 */
export function defaultAudioIndex(
  tracks: readonly AudioTrack[],
): number | null {
  if (tracks.length === 0) return null;
  return (tracks.find((track) => track.isDefault) ?? tracks[0]).index;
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

/** `true` when the query already names the audio stream to play. */
function hasAudioStreamIndex(query: string): boolean {
  return query
    .split('&')
    .some((param) => /^audiostreemindex=/i.test(param));
}

/**
 * Make sure the proxied URL names the chosen audio stream, even if Jellyfin
 * left it out of the session it returned (S2).
 */
function withAudioStreamIndex(
  query: string,
  audioStreamIndex: number | undefined,
): string {
  if (audioStreamIndex === undefined) return query;
  if (hasAudioStreamIndex(query)) return query;
  return query
    ? `${query}&AudioStreamIndex=${audioStreamIndex}`
    : `AudioStreamIndex=${audioStreamIndex}`;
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
  /** `items.id → Jellyfin media source`, remembered from the negotiation. */
  const mediaSources = new Map<number, { itemId: string; sourceId: string }>();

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

  /**
   * Jellyfin item id + media source id of a direct-stream item. Normally the
   * negotiation cached them; a `/file` request that arrives without a warm
   * cache (a reload on that URL) asks Jellyfin once more.
   */
  async function staticSource(
    itemId: number,
  ): Promise<{ itemId: string; sourceId: string }> {
    const cached = mediaSources.get(itemId);
    if (cached) return cached;
    const id = await jellyfinItemId(itemId);
    const source = await jellyfin.playbackInfo(id, buildDeviceProfile({}));
    if (!source.mediaSourceId) {
      throw new PlaybackError(`jellyfin has no media source for ${id}`, 404);
    }
    const wanted = { itemId: id, sourceId: source.mediaSourceId };
    mediaSources.set(itemId, wanted);
    return wanted;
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

  /** Headers the browser needs from a static stream, and nothing else. */
  function staticHeaders(response: Response): Record<string, string> {
    const headers: Record<string, string> = {};
    const contentType = response.headers.get('content-type');
    if (contentType) headers['content-type'] = contentType;
    for (const name of [
      'content-length',
      'content-range',
      'accept-ranges',
      'last-modified',
      'etag',
    ]) {
      const value = response.headers.get(name);
      if (value) headers[name] = value;
    }
    return headers;
  }

  return {
    async getStream(itemId, capabilities = {}, audioStreamIndex, forceHls = false) {
      // A new playback session always asks Jellyfin which item it is now: a
      // better version (T8) replaces the file, so Jellyfin drops the old item
      // and indexes a new one under a new id. Remembering the old id answered
      // 502 `upstream` for the rest of the process lifetime. Segment and file
      // requests of a running session keep using the ids this negotiation
      // stores below. A switch of audio track is one more negotiation (S2).
      jellyfinIds.delete(itemId);
      mediaSources.delete(itemId);
      const id = await jellyfinItemId(itemId);
      const source = await jellyfin.playbackInfo(
        id,
        buildDeviceProfile(capabilities),
        audioStreamIndex,
      );

      const audioTracks = audioTrackList(source.audioStreams);
      const defaultIndex = defaultAudioIndex(audioTracks);
      // A requested stream must exist in this file: otherwise the player would
      // mark one track while Jellyfin played another (or the default).
      if (
        audioStreamIndex !== undefined &&
        !audioTracks.some((track) => track.index === audioStreamIndex)
      ) {
        throw new PlaybackError(
          `audio stream ${audioStreamIndex} is not in item ${itemId}`,
          400,
        );
      }
      const selectedAudioIndex = audioStreamIndex ?? defaultIndex;
      // A progressive `<video src>` of a multi-audio file always plays the
      // file's own default track, so a chosen non-default one must come from
      // Jellyfin's HLS (S2). Everything else keeps the T9d decision.
      const nonDefaultChoice =
        audioStreamIndex !== undefined && audioStreamIndex !== defaultIndex;
      const delivery: Delivery = forceHls || nonDefaultChoice
        ? 'hls'
        : chooseDelivery(source, capabilities);

      if (delivery === 'direct') {
        // The original file, same origin, no Jellyfin host and no key: the
        // player only needs a `<video src>` (T9d).
        mediaSources.set(itemId, {
          itemId: id,
          sourceId: source.mediaSourceId,
        });
        return {
          streamUrl: `${PROXY_PREFIX}/${itemId}/file`,
          delivery: 'direct',
          audioTracks,
          selectedAudioIndex,
        };
      }

      // HLS is the only path that runs ffmpeg, so the fast transcode dir is
      // only worth negotiating for it.
      await ensureSettings();
      // A transcode URL wins: it already carries the negotiated session.
      const raw = source.transcodingUrl.trim() || source.directStreamUrl.trim();
      if (!raw) throw new PlaybackError(`jellyfin has no stream for ${id}`);

      const parsed = parseSourceUrl(raw, jellyfin.baseUrl);
      const url = `${PROXY_PREFIX}/${itemId}/stream/${parsed.child}`;
      const query = withAudioStreamIndex(parsed.query, audioStreamIndex);
      return {
        streamUrl: query ? `${url}?${query}` : url,
        delivery: 'hls',
        audioTracks,
        selectedAudioIndex,
      };
    },

    async openFile(itemId, range, signal) {
      const media = await staticSource(itemId);
      let response: Response;
      try {
        response = await jellyfin.openStaticStream(
          media.itemId,
          media.sourceId,
          {
            range,
            signal,
          },
        );
      } catch (error) {
        // The browser went away (a seek, a closed tab): nothing to answer.
        if (error instanceof Error && error.name === 'AbortError') {
          throw new PlaybackError('client disconnected', 499);
        }
        throw error;
      }

      const status = response.status;
      // 401 also means "wrong key", which the browser must not learn.
      if (status === 401 || status === 404) {
        throw new PlaybackError(`jellyfin answered ${status}`, 404);
      }
      // A Range Jellyfin cannot satisfy keeps its own answer and Content-Range
      // (`bytes */total`), which is how a browser learns the real size.
      if (status === 416) {
        return { status, headers: staticHeaders(response), body: null };
      }
      if (!response.ok) {
        throw new PlaybackError(`jellyfin answered ${status}`);
      }

      const headers = staticHeaders(response);
      headers['content-type'] = headers['content-type'] ?? 'video/mp4';
      return { status, headers, body: response.body };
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
