import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createJellyfin, type JellyfinFetch } from '../src/jellyfin.js';
import { createLibrary, type LibraryStore } from '../src/library.js';
import {
  buildDeviceProfile,
  chooseDelivery,
  createPlayback,
  type DeliverySource,
  type PlaybackCapabilities,
} from '../src/playback.js';
import type { Jellyfin } from '../src/jellyfin.js';

const JELLYFIN_BASE = 'http://jellyfin.test:8096';
const JELLYFIN_KEY = 'jellyfin-secret-key';
const JF_ITEM_ID = 'jf-abc123';
const TMDB_ID = 603;

const HLS_URL =
  `/videos/${JF_ITEM_ID}/master.m3u8?DeviceId=tv1&MediaSourceId=ms1` +
  `&TranscodingProtocol=hls&AudioCodec=aac&api_key=${JELLYFIN_KEY}`;
const DIRECT_URL =
  `/videos/${JF_ITEM_ID}/stream?static=true&MediaSourceId=ms1` +
  `&api_key=${JELLYFIN_KEY}`;

/** `MediaSources[0]` of a YTS-like release: MP4/H.264 8-bit/AAC. */
const MP4_SOURCE = {
  TranscodingUrl: HLS_URL,
  DirectStreamUrl: DIRECT_URL,
  Container: 'mov,mp4,m4a,3gp,3g2,mj2',
  Id: 'ms1',
  MediaStreams: [
    { Type: 'Video', Codec: 'h264', BitDepth: 8, Profile: 'High' },
    { Type: 'Audio', Codec: 'aac' },
  ],
};

const PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=8000000',
  `${JELLYFIN_BASE}/videos/${JF_ITEM_ID}/hls1/main/1.ts?DeviceId=tv1` +
    `&api_key=${JELLYFIN_KEY}`,
  'hls1/main/0.ts?DeviceId=tv1',
].join('\n');

interface Call {
  url: string;
  init?: RequestInit;
}

interface Upstream {
  /** `MediaSources[0]` of the PlaybackInfo answer. */
  playback?: Record<string, unknown>;
  /** Answer for a `/videos/...` or `/Videos/...` request. */
  media?: (url: URL, init?: RequestInit) => Response;
}

let db: Database.Database;
let library: LibraryStore;
let itemId: number;
let calls: Call[];
let upstream: Upstream;
let app: ReturnType<typeof buildApp>;
let cookie: string;
/** The id Jellyfin currently lists the movie under; a file swap changes it. */
let listedId: string;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const fetchImpl: JellyfinFetch = async (url, init) => {
  calls.push({ url, init });
  const parsed = new URL(url);
  if (parsed.pathname === '/Items') {
    return json({
      Items: [
        { Id: 'other', Name: 'Hope 2', ProviderIds: { Tmdb: '999' } },
        {
          Id: listedId,
          Name: 'Hope',
          ProviderIds: { Tmdb: String(TMDB_ID) },
        },
      ],
    });
  }
  if (parsed.pathname === '/Users') {
    return json([
      { Id: 'viewer', Policy: { IsAdministrator: false } },
      { Id: 'admin-user', Policy: { IsAdministrator: true } },
    ]);
  }
  if (parsed.pathname === `/Items/${listedId}/PlaybackInfo`) {
    return json({ MediaSources: [upstream.playback ?? {}] });
  }
  if (/^\/videos\//i.test(parsed.pathname)) {
    return upstream.media
      ? upstream.media(parsed, init)
      : new Response(null, { status: 404 });
  }
  return new Response(null, { status: 404 });
};

function authHeaders(call: Call): Record<string, string> {
  return (call.init?.headers ?? {}) as Record<string, string>;
}

function playbackInfoCall(): Call {
  const call = calls.find((entry) => entry.url.includes('/PlaybackInfo'));
  if (!call) throw new Error('PlaybackInfo was never called');
  return call;
}

function sentProfile(): Record<string, unknown> {
  const body = String(playbackInfoCall().init?.body ?? '{}');
  const parsed = JSON.parse(body) as {
    DeviceProfile?: Record<string, unknown>;
  };
  if (!parsed.DeviceProfile) throw new Error('no DeviceProfile was sent');
  return parsed.DeviceProfile;
}

function profileText(profile: Record<string, unknown>): string {
  return JSON.stringify(profile).toLowerCase();
}

function mediaCalls(): Call[] {
  return calls.filter((entry) =>
    /^\/videos\//i.test(new URL(entry.url).pathname),
  );
}

async function startStream(
  payload: unknown = {},
): Promise<{ status: number; streamUrl: string; raw: string }> {
  const res = await app.inject({
    method: 'POST',
    url: `/api/playback/${itemId}/start`,
    headers: { cookie: `cinema_session=${cookie}` },
    payload: payload as object,
  });
  const body = res.json() as { streamUrl?: string };
  return {
    status: res.statusCode,
    streamUrl: body.streamUrl ?? '',
    raw: res.body,
  };
}

async function loginCookie(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: 'secret123' },
  });
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie)
    ? setCookie.join('; ')
    : String(setCookie ?? '');
  return parseCookies(raw).cinema_session;
}

beforeEach(async () => {
  db = new Database(':memory:');
  migrate(db);
  library = createLibrary(db);
  const item = library.create({ tmdbId: TMDB_ID, title: 'Hope', year: 2026 });
  itemId = item.id;
  library.update(itemId, {
    mediaState: 'ready',
    filePath: '/data/media/movies/Hope (2026)/Hope (2026).mkv',
    mediaReadyAt: Date.now(),
  });

  calls = [];
  listedId = JF_ITEM_ID;
  upstream = {
    playback: { TranscodingUrl: HLS_URL, DirectStreamUrl: DIRECT_URL },
  };

  app = buildApp({
    auth: createAuth(db, 'secret123'),
    db,
    jellyfin: createJellyfin({
      baseUrl: JELLYFIN_BASE,
      apiKey: JELLYFIN_KEY,
      fetch: fetchImpl,
    }),
  });
  await app.ready();
  cookie = await loginCookie();
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe('POST /api/playback/:itemId/start', () => {
  it('returns a proxied HLS URL without host or api key', async () => {
    const { status, streamUrl, raw } = await startStream();

    expect(status).toBe(200);
    expect(streamUrl).toContain(`/api/playback/${itemId}/stream`);
    expect(streamUrl).toContain('master.m3u8');
    expect(streamUrl).toContain('DeviceId=tv1');
    for (const leaked of ['jellyfin.test', 'api_key', JELLYFIN_KEY]) {
      expect(streamUrl).not.toContain(leaked);
      expect(raw).not.toContain(leaked);
    }
  });

  it('asks PlaybackInfo for the Jellyfin item with auth and a DeviceProfile', async () => {
    await startStream();

    expect(calls[0].url).toContain('/Items?');
    const info = playbackInfoCall();
    expect(new URL(info.url).pathname).toBe(
      `/Items/${JF_ITEM_ID}/PlaybackInfo`,
    );
    expect(info.init?.method).toBe('POST');
    expect(authHeaders(info)).toMatchObject({
      Authorization: `MediaBrowser Token="${JELLYFIN_KEY}"`,
    });
    expect(authHeaders(info)).not.toHaveProperty('X-Emby-Token');
  });

  it('sends the admin UserId and forces HLS with stream copy (Jellyfin 12)', async () => {
    await startStream();

    const body = JSON.parse(String(playbackInfoCall().init?.body));
    expect(body).toMatchObject({
      UserId: 'admin-user',
      EnableDirectPlay: false,
      EnableDirectStream: false,
      EnableTranscoding: true,
      AllowVideoStreamCopy: true,
      AllowAudioStreamCopy: true,
    });
    expect(body.DeviceProfile).toBeTruthy();
  });

  it('declares external subtitle delivery so Jellyfin never burns one in (L26)', async () => {
    await startStream();

    const body = JSON.parse(String(playbackInfoCall().init?.body));
    // Without a subtitle profile the device accepts, Jellyfin picks a sidecar
    // .srt (user SubtitleMode=Default) and burns it into the picture
    // (SubtitleMethod=Encode): a 2nd subtitle OFF/offset cannot touch plus a
    // full video transcode. `SubtitleStreamIndex: -1` does NOT prevent it.
    expect(body.DeviceProfile.SubtitleProfiles).toEqual(
      expect.arrayContaining([
        { Format: 'vtt', Method: 'External' },
        { Format: 'srt', Method: 'External' },
      ]),
    );
    expect(
      body.DeviceProfile.SubtitleProfiles.every(
        (profile: { Method: string }) => profile.Method === 'External',
      ),
    ).toBe(true);
    expect(body).not.toHaveProperty('SubtitleStreamIndex');
  });

  it('builds a profile that forbids MKV and DTS/TrueHD', async () => {
    await startStream();

    const profile = sentProfile();
    const text = profileText(profile);
    expect(text).not.toContain('mkv');
    expect(text).not.toContain('dts');
    expect(text).not.toContain('truehd');
    expect(text).toContain('h264');
    expect(text).toContain('hevc');
    expect(text).toContain('eac3');
    expect(profile.MaxStreamingBitrate).toBe(120_000_000);
  });

  it('drops HEVC and AC-3/E-AC-3 when the browser reports them missing', async () => {
    const { status } = await startStream({
      capabilities: { hevc: false, ac3: false },
    });

    expect(status).toBe(200);
    const text = profileText(sentProfile());
    expect(text).not.toContain('hevc');
    expect(text).not.toContain('ac3');
    expect(text).toContain('h264');
    expect(text).toContain('aac');
  });

  it('falls back to DirectStreamUrl when there is no transcoding URL', async () => {
    upstream.playback = { DirectStreamUrl: DIRECT_URL };

    const { status, streamUrl } = await startStream();

    expect(status).toBe(200);
    expect(streamUrl).toContain(`/api/playback/${itemId}/stream/stream?`);
    expect(streamUrl).toContain('static=true');
  });

  it('follows the movie to its new Jellyfin id after a file swap (T8)', async () => {
    const first = await startStream();
    expect(first.status).toBe(200);

    // The better version replaced the file: Jellyfin dropped the old item and
    // indexed the new one under a new id; the old id now answers 404.
    listedId = 'jf-upgraded';
    calls = [];
    const second = await startStream();

    expect(second.status).toBe(200);
    expect(
      calls.filter((entry) => entry.url.includes('/PlaybackInfo')).map(
        (entry) => new URL(entry.url).pathname,
      ),
    ).toEqual(['/Items/jf-upgraded/PlaybackInfo']);
  });

  it('answers 502 upstream when Jellyfin offers no stream', async () => {
    upstream.playback = {};

    const { status, raw } = await startStream();

    expect(status).toBe(502);
    expect(JSON.parse(raw)).toEqual({ error: 'upstream' });
  });

  it('answers 404 not_found for an item Jellyfin does not list', async () => {
    const unknown = library.create({ tmdbId: 424242, title: 'Unknown' });

    const res = await app.inject({
      method: 'POST',
      url: `/api/playback/${unknown.id}/start`,
      headers: { cookie: `cinema_session=${cookie}` },
      payload: {},
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('answers 404 not_found for an unknown library item', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/playback/9999/start',
      headers: { cookie: `cinema_session=${cookie}` },
      payload: {},
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('answers 503 unavailable without a Jellyfin API key', async () => {
    const keyless = buildApp({
      auth: createAuth(db, 'secret123'),
      db,
      jellyfin: createJellyfin({ baseUrl: JELLYFIN_BASE, fetch: fetchImpl }),
    });
    await keyless.ready();
    const res = await keyless.inject({
      method: 'POST',
      url: `/api/playback/${itemId}/start`,
      headers: { cookie: `cinema_session=${cookie}` },
      payload: {},
    });
    await keyless.close();

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'unavailable' });
  });
});

describe('GET /api/playback/:itemId/stream', () => {
  it('forwards the playlist to Jellyfin with the server-side api key', async () => {
    upstream.media = () =>
      new Response(PLAYLIST, {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      });
    const { streamUrl } = await startStream();

    const res = await app.inject({
      method: 'GET',
      url: streamUrl,
      headers: { cookie: `cinema_session=${cookie}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/vnd.apple.mpegurl');

    const upstreamUrl = new URL(mediaCalls()[0].url);
    expect(upstreamUrl.origin).toBe(JELLYFIN_BASE);
    expect(upstreamUrl.pathname).toBe(`/videos/${JF_ITEM_ID}/master.m3u8`);
    expect(upstreamUrl.searchParams.get('DeviceId')).toBe('tv1');
    // Jellyfin 12 rejects ?api_key=: the key travels only in the header.
    expect(upstreamUrl.searchParams.get('api_key')).toBeNull();
    expect(authHeaders(mediaCalls()[0])).toEqual({
      Authorization: `MediaBrowser Token="${JELLYFIN_KEY}"`,
    });
  });

  it('rewrites absolute Jellyfin URLs in playlists into proxy URLs', async () => {
    upstream.media = () =>
      new Response(PLAYLIST, {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      });
    const { streamUrl } = await startStream();

    const res = await app.inject({
      method: 'GET',
      url: streamUrl,
      headers: { cookie: `cinema_session=${cookie}` },
    });

    const body = res.body;
    expect(body).toContain(
      `/api/playback/${itemId}/stream/hls1/main/1.ts?DeviceId=tv1`,
    );
    // Relative URIs already resolve inside the proxy and stay untouched.
    expect(body).toContain('hls1/main/0.ts?DeviceId=tv1');
    for (const leaked of ['jellyfin.test', 'api_key', JELLYFIN_KEY]) {
      expect(body).not.toContain(leaked);
    }
  });

  it('streams non-playlist bodies untouched', async () => {
    const segment = new Uint8Array([0x47, 0x00, 0x01, 0xff]);
    upstream.media = () =>
      new Response(segment, {
        status: 206,
        headers: {
          'content-type': 'video/mp2t',
          'content-length': String(segment.length),
          'content-range': 'bytes 0-3/1000',
        },
      });
    const { streamUrl } = await startStream();
    const segmentUrl = streamUrl.replace('master.m3u8', 'hls1/main/0.ts');

    const res = await app.inject({
      method: 'GET',
      url: segmentUrl,
      headers: { cookie: `cinema_session=${cookie}` },
    });

    expect(res.statusCode).toBe(206);
    expect(res.headers['content-type']).toBe('video/mp2t');
    expect(res.headers['content-range']).toBe('bytes 0-3/1000');
    expect(Array.from(res.rawPayload)).toEqual(Array.from(segment));
    const upstreamUrl = new URL(mediaCalls()[0].url);
    expect(upstreamUrl.pathname).toBe(`/videos/${JF_ITEM_ID}/hls1/main/0.ts`);
  });

  it('never forwards a client-supplied api key', async () => {
    upstream.media = () => new Response(null, { status: 200 });
    const { streamUrl } = await startStream();

    await app.inject({
      method: 'GET',
      url: `${streamUrl}&api_key=evil-key`,
      headers: { cookie: `cinema_session=${cookie}` },
    });

    const forwarded = mediaCalls()[0].url;
    expect(forwarded).not.toContain('evil-key');
    expect(new URL(forwarded).searchParams.getAll('api_key')).toHaveLength(0);
  });

  it('maps upstream 401 and 404 to 404 not_found', async () => {
    for (const status of [401, 404]) {
      calls = [];
      upstream.media = () => new Response(null, { status });
      const { streamUrl } = await startStream();

      const res = await app.inject({
        method: 'GET',
        url: streamUrl,
        headers: { cookie: `cinema_session=${cookie}` },
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'not_found' });
      expect(res.body).not.toContain(JELLYFIN_KEY);
    }
  });

  it('maps any other upstream error to 502 upstream', async () => {
    upstream.media = () => new Response(null, { status: 500 });
    const { streamUrl } = await startStream();

    const res = await app.inject({
      method: 'GET',
      url: streamUrl,
      headers: { cookie: `cinema_session=${cookie}` },
    });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'upstream' });
    expect(res.body).not.toContain(JELLYFIN_KEY);
  });

  it('answers 404 not_found for a request without a stream path', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/playback/${itemId}/stream`,
      headers: { cookie: `cinema_session=${cookie}` },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });
});

describe('playback auth', () => {
  it('requires the session cookie', async () => {
    const start = await app.inject({
      method: 'POST',
      url: `/api/playback/${itemId}/start`,
      payload: {},
    });
    const stream = await app.inject({
      method: 'GET',
      url: `/api/playback/${itemId}/stream/master.m3u8`,
    });
    const file = await app.inject({
      method: 'GET',
      url: `/api/playback/${itemId}/file`,
    });

    expect(start.statusCode).toBe(401);
    expect(start.json()).toEqual({ error: 'unauthorized' });
    expect(stream.statusCode).toBe(401);
    expect(stream.json()).toEqual({ error: 'unauthorized' });
    expect(file.statusCode).toBe(401);
    expect(file.json()).toEqual({ error: 'unauthorized' });
    expect(calls).toHaveLength(0);
  });
});

describe('buildDeviceProfile', () => {
  it('whitelists browser containers and an H.264/AAC HLS fallback', () => {
    const profile = buildDeviceProfile() as {
      DirectPlayProfiles: { Container: string }[];
      TranscodingProfiles: {
        Container: string;
        VideoCodec: string;
        AudioCodec: string;
        Protocol: string;
      }[];
    };

    const containers = profile.DirectPlayProfiles.map((entry) =>
      entry.Container.toLowerCase(),
    );
    expect(containers).toEqual(['mp4,m4v', 'hls']);
    expect(containers.join(',')).not.toContain('mkv');

    const hls = profile.TranscodingProfiles[0];
    expect(hls).toMatchObject({
      VideoCodec: 'h264',
      AudioCodec: 'aac',
      Protocol: 'hls',
    });
    expect(
      profile.TranscodingProfiles.every(
        (entry) => entry.VideoCodec === 'h264' && entry.AudioCodec === 'aac',
      ),
    ).toBe(true);
  });

  it('keeps AC-3/E-AC-3 only while the browser supports them', () => {
    expect(profileText(buildDeviceProfile())).toContain('eac3');
    const withoutAc3 = profileText(buildDeviceProfile({ ac3: false }));
    expect(withoutAc3).not.toContain('ac3');
    expect(withoutAc3).toContain('aac');
  });
});

describe('createPlayback streaming settings', () => {
  function stubJellyfin(ensure: () => Promise<boolean>): {
    jellyfin: Jellyfin;
    ensureCalls: () => number;
  } {
    let calls = 0;
    const jellyfin = {
      baseUrl: 'http://jf',
      ensureStreamingSettings: async () => {
        calls += 1;
        return ensure();
      },
      refreshLibrary: async () => {},
      findMovieByTmdbId: async () => ({ id: 'jf1', name: 'Hope', tmdbId: '1' }),
      playbackInfo: async () => ({
        transcodingUrl: '/videos/jf1/master.m3u8?PlaySessionId=p',
        directStreamUrl: '',
        container: 'mkv',
        mediaSourceId: 'ms1',
        videoCodec: 'h264',
        videoBitDepth: 8,
        videoProfile: 'High',
        audioCodec: 'aac',
      }),
      openVideo: async () => new Response(null, { status: 200 }),
    } as unknown as Jellyfin;
    return { jellyfin, ensureCalls: () => calls };
  }

  function libraryWithItem(): { library: LibraryStore; id: number } {
    const db = new Database(':memory:');
    migrate(db);
    const library = createLibrary(db);
    const item = library.create({ tmdbId: 1, title: 'Hope', year: 2026 });
    return { library, id: item.id };
  }

  it('applies the transcode settings once, before the first stream', async () => {
    const { library, id } = libraryWithItem();
    const { jellyfin, ensureCalls } = stubJellyfin(async () => true);
    const playback = createPlayback({
      library,
      jellyfin,
      transcodePath: '/transcode',
    });

    await playback.getStream(id);
    await playback.getStream(id);

    expect(ensureCalls()).toBe(1);
  });

  it('still starts the stream when the settings cannot be applied', async () => {
    const { library, id } = libraryWithItem();
    const warnings: string[] = [];
    const { jellyfin, ensureCalls } = stubJellyfin(async () => {
      throw new Error('jellyfin down');
    });
    const playback = createPlayback({
      library,
      jellyfin,
      transcodePath: '/transcode',
      onWarning: (message) => warnings.push(message),
    });

    const stream = await playback.getStream(id);

    expect(stream.streamUrl).toContain(`/api/playback/${id}/stream/`);
    expect(warnings[0]).toContain('jellyfin down');
    // A failure is retried on the next play.
    await playback.getStream(id);
    expect(ensureCalls()).toBe(2);
  });

  it('leaves Jellyfin untouched without a transcode path', async () => {
    const { library, id } = libraryWithItem();
    const { jellyfin, ensureCalls } = stubJellyfin(async () => true);
    const playback = createPlayback({ library, jellyfin });

    await playback.getStream(id);

    expect(ensureCalls()).toBe(0);
  });
});

describe('chooseDelivery (T9d)', () => {
  /** A YTS-like release: MP4 container, H.264 8-bit, AAC. */
  const AS_YTS: DeliverySource = {
    container: 'mov,mp4,m4a,3gp,3g2,mj2',
    mediaSourceId: 'ms1',
    videoCodec: 'h264',
    videoBitDepth: 8,
    videoProfile: 'High',
    audioCodec: 'aac',
  };

  interface Case {
    name: string;
    patch: Partial<DeliverySource>;
    capabilities?: PlaybackCapabilities;
    expected: 'direct' | 'hls';
  }

  const cases: Case[] = [
    { name: 'YTS-like MP4 H.264 8-bit AAC', patch: {}, expected: 'direct' },
    { name: 'container mp4', patch: { container: 'mp4' }, expected: 'direct' },
    { name: 'container m4v', patch: { container: 'm4v' }, expected: 'direct' },
    { name: 'container mov', patch: { container: 'mov' }, expected: 'direct' },
    { name: 'container mkv', patch: { container: 'mkv' }, expected: 'hls' },
    { name: 'container empty', patch: { container: '' }, expected: 'hls' },
    {
      name: 'no media source id',
      patch: { mediaSourceId: '' },
      expected: 'hls',
    },
    {
      name: 'no video stream',
      patch: { videoCodec: '' },
      expected: 'hls',
    },
    {
      name: 'VP9 video',
      patch: { videoCodec: 'vp9' },
      expected: 'hls',
    },
    {
      name: 'HEVC while the browser may play it',
      patch: { videoCodec: 'hevc' },
      expected: 'direct',
    },
    {
      name: 'HEVC when the browser claims it',
      patch: { videoCodec: 'hevc' },
      capabilities: { hevc: true },
      expected: 'direct',
    },
    {
      name: 'HEVC when the browser cannot play it',
      patch: { videoCodec: 'hevc' },
      capabilities: { hevc: false },
      expected: 'hls',
    },
    {
      name: 'H.264 10-bit (Hi10P) bit depth',
      patch: { videoBitDepth: 10 },
      expected: 'hls',
    },
    {
      name: 'H.264 High 10 profile',
      patch: { videoProfile: 'High 10' },
      expected: 'hls',
    },
    {
      name: 'H.264 with an unknown bit depth',
      patch: { videoBitDepth: 0 },
      expected: 'direct',
    },
    { name: 'audio dts', patch: { audioCodec: 'dts' }, expected: 'hls' },
    {
      name: 'audio truehd',
      patch: { audioCodec: 'truehd' },
      expected: 'hls',
    },
    { name: 'audio mp3', patch: { audioCodec: 'mp3' }, expected: 'direct' },
    {
      name: 'audio ac3 while the browser may play it',
      patch: { audioCodec: 'ac3' },
      expected: 'direct',
    },
    {
      name: 'audio ac3 when the browser claims it',
      patch: { audioCodec: 'ac3' },
      capabilities: { ac3: true },
      expected: 'direct',
    },
    {
      name: 'audio ac3 when the browser cannot play it',
      patch: { audioCodec: 'ac3' },
      capabilities: { ac3: false },
      expected: 'hls',
    },
    {
      name: 'audio eac3 when the browser cannot play it',
      patch: { audioCodec: 'eac3' },
      capabilities: { ac3: false },
      expected: 'hls',
    },
  ];

  for (const testCase of cases) {
    it(`answers ${testCase.expected} for ${testCase.name}`, () => {
      const source: DeliverySource = { ...AS_YTS, ...testCase.patch };
      expect(chooseDelivery(source, testCase.capabilities)).toBe(
        testCase.expected,
      );
    });
  }

  it('defaults every capability to supported', () => {
    expect(chooseDelivery(AS_YTS)).toBe('direct');
  });
});

describe('POST /api/playback/:itemId/start delivery (T9d)', () => {
  it('sends a browser-compatible MP4 to the original file with Range', async () => {
    upstream.playback = MP4_SOURCE;

    const { status, streamUrl, raw } = await startStream();

    expect(status).toBe(200);
    expect(streamUrl).toBe(`/api/playback/${itemId}/file`);
    expect(JSON.parse(raw)).toEqual({
      streamUrl: `/api/playback/${itemId}/file`,
      delivery: 'direct',
    });
    for (const leaked of ['jellyfin.test', 'api_key', JELLYFIN_KEY]) {
      expect(raw).not.toContain(leaked);
    }
  });

  it('keeps HLS for a container the browser cannot play', async () => {
    upstream.playback = {
      ...MP4_SOURCE,
      Container: 'mkv',
      MediaStreams: [
        { Type: 'Video', Codec: 'h264', BitDepth: 8, Profile: 'High' },
        { Type: 'Audio', Codec: 'dts' },
      ],
    };

    const { status, streamUrl, raw } = await startStream();

    expect(status).toBe(200);
    expect(streamUrl).toContain(`/api/playback/${itemId}/stream`);
    expect(JSON.parse(raw).delivery).toBe('hls');
  });

  it('keeps HLS for HEVC when the browser reports no HEVC', async () => {
    upstream.playback = {
      ...MP4_SOURCE,
      MediaStreams: [
        { Type: 'Video', Codec: 'hevc', BitDepth: 10, Profile: 'Main 10' },
        { Type: 'Audio', Codec: 'eac3' },
      ],
    };

    const { raw } = await startStream({
      capabilities: { hevc: false, ac3: false },
    });

    expect(JSON.parse(raw).delivery).toBe('hls');
  });
});

describe('GET /api/playback/:itemId/file (T9d)', () => {
  /** Bytes the fake Jellyfin serves for a static stream request. */
  const BYTES = new Uint8Array([
    0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70,
  ]);

  /** Static-stream answer for a partial request (206) by default. */
  function staticAnswer(
    status = 206,
    headers: Record<string, string> = {
      'content-type': 'video/mp4',
      'content-length': String(BYTES.length),
      'content-range': 'bytes 0-7/1000',
      'accept-ranges': 'bytes',
      'last-modified': 'Wed, 21 Oct 2015 07:28:00 GMT',
      etag: '"deadbeef"',
    },
  ): void {
    upstream.playback = MP4_SOURCE;
    upstream.media = () => new Response(BYTES, { status, headers });
  }

  async function getFile(
    method: 'GET' | 'HEAD' = 'GET',
    range?: string,
  ): Promise<{
    status: number;
    headers: Record<string, unknown>;
    body: string;
    bytes: number[];
    headersText: string;
  }> {
    const res = await app.inject({
      method,
      url: `/api/playback/${itemId}/file`,
      headers: {
        cookie: `cinema_session=${cookie}`,
        ...(range ? { range } : {}),
      },
    });
    return {
      status: res.statusCode,
      headers: res.headers,
      body: res.body,
      bytes: Array.from(res.rawPayload),
      headersText: JSON.stringify(res.headers),
    };
  }

  it('forwards Range to Jellyfin and passes 206 + Content-Range back', async () => {
    staticAnswer();

    const result = await getFile('GET', 'bytes=0-7');

    expect(result.status).toBe(206);
    expect(result.headers['content-type']).toBe('video/mp4');
    expect(result.headers['content-length']).toBe(String(BYTES.length));
    expect(result.headers['content-range']).toBe('bytes 0-7/1000');
    expect(result.headers['accept-ranges']).toBe('bytes');
    expect(result.headers['last-modified']).toBe(
      'Wed, 21 Oct 2015 07:28:00 GMT',
    );
    expect(result.headers.etag).toBe('"deadbeef"');
    expect(result.bytes).toEqual(Array.from(BYTES));

    const upstreamCall = mediaCalls()[0];
    const upstreamUrl = new URL(upstreamCall.url);
    expect(upstreamUrl.pathname).toBe(`/Videos/${JF_ITEM_ID}/stream`);
    expect(upstreamUrl.searchParams.get('static')).toBe('true');
    expect(upstreamUrl.searchParams.get('mediaSourceId')).toBe('ms1');
    expect(upstreamUrl.searchParams.get('api_key')).toBeNull();
    expect(authHeaders(upstreamCall)).toMatchObject({
      Authorization: `MediaBrowser Token="${JELLYFIN_KEY}"`,
      Range: 'bytes=0-7',
    });
  });

  it('streams the whole file without a Range header', async () => {
    staticAnswer(200, {
      'content-type': 'video/mp4',
      'content-length': String(BYTES.length),
      'accept-ranges': 'bytes',
    });

    const result = await getFile();

    expect(result.status).toBe(200);
    expect(result.bytes).toEqual(Array.from(BYTES));
    expect(authHeaders(mediaCalls()[0])).not.toHaveProperty('Range');
  });

  it('answers HEAD with the upstream headers and no body', async () => {
    staticAnswer();

    const result = await getFile('HEAD', 'bytes=0-7');

    expect(result.status).toBe(206);
    expect(result.headers['content-range']).toBe('bytes 0-7/1000');
    expect(result.body).toBe('');
    expect(authHeaders(mediaCalls()[0])).toMatchObject({
      Range: 'bytes=0-7',
    });
  });

  it('never leaks the Jellyfin host or the api key', async () => {
    staticAnswer();

    const result = await getFile('GET', 'bytes=0-7');

    for (const leaked of ['jellyfin.test', 'api_key', JELLYFIN_KEY]) {
      expect(result.headersText).not.toContain(leaked);
      expect(result.body).not.toContain(leaked);
    }
    for (const name of Object.keys(result.headers)) {
      expect(name.toLowerCase()).not.toContain('jellyfin');
    }
    expect(result.body).toBe(Buffer.from(Array.from(BYTES)).toString('latin1'));
  });

  it('maps upstream 401 and 404 to 404 not_found', async () => {
    for (const status of [401, 404]) {
      calls = [];
      staticAnswer(status, {});
      const result = await getFile('GET', 'bytes=0-7');

      expect(result.status, `upstream ${status}`).toBe(404);
      expect(JSON.parse(result.body)).toEqual({ error: 'not_found' });
      expect(result.headersText).not.toContain(JELLYFIN_KEY);
    }
  });

  it('maps any other upstream error to 502 upstream', async () => {
    staticAnswer(500, {});

    const result = await getFile('GET', 'bytes=0-7');

    expect(result.status).toBe(502);
    expect(JSON.parse(result.body)).toEqual({ error: 'upstream' });
    expect(result.headersText).not.toContain(JELLYFIN_KEY);
  });

  it('passes an unsatisfiable Range (416) through with its Content-Range', async () => {
    staticAnswer(416, {
      'content-type': 'text/plain',
      'content-range': 'bytes */1000',
    });

    const result = await getFile('GET', 'bytes=2000-');

    expect(result.status).toBe(416);
    expect(result.headers['content-range']).toBe('bytes */1000');
  });

  it('aborts the upstream request when the client disconnects', async () => {
    upstream.playback = MP4_SOURCE;
    let upstreamSignal: AbortSignal | undefined;
    const endless = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(BYTES);
      },
    });
    upstream.media = (_url, init) => {
      upstreamSignal = init?.signal ?? undefined;
      return new Response(endless, {
        status: 206,
        headers: {
          'content-type': 'video/mp4',
          'content-range': 'bytes 0-7/1000',
        },
      });
    };
    // Negotiate first so the media source id is cached (a real player does).
    await startStream();

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const request = http.get(
        `${address}/api/playback/${itemId}/file`,
        { headers: { cookie: `cinema_session=${cookie}`, range: 'bytes=0-' } },
        (response) => {
          response.once('data', () => {
            settled = true;
            request.destroy();
            resolve();
          });
          response.resume();
        },
      );
      request.on('error', (error) => {
        // A deliberate destroy can surface as ECONNRESET.
        if (!settled) reject(error);
      });
    });

    const abortBy = Date.now() + 2000;
    while (!upstreamSignal?.aborted && Date.now() < abortBy) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(upstreamSignal?.aborted).toBe(true);
  });
});
