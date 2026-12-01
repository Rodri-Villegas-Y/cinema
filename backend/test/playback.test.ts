import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createJellyfin, type JellyfinFetch } from '../src/jellyfin.js';
import { createLibrary, type LibraryStore } from '../src/library.js';
import { buildDeviceProfile, createPlayback } from '../src/playback.js';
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
  /** Answer for a `/videos/...` request. */
  media?: (url: URL) => Response;
}

let db: Database.Database;
let library: LibraryStore;
let itemId: number;
let calls: Call[];
let upstream: Upstream;
let app: ReturnType<typeof buildApp>;
let cookie: string;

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
          Id: JF_ITEM_ID,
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
  if (parsed.pathname === `/Items/${JF_ITEM_ID}/PlaybackInfo`) {
    return json({ MediaSources: [upstream.playback ?? {}] });
  }
  if (parsed.pathname.startsWith('/videos/')) {
    return upstream.media
      ? upstream.media(parsed)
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
    new URL(entry.url).pathname.startsWith('/videos/'),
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

    expect(start.statusCode).toBe(401);
    expect(start.json()).toEqual({ error: 'unauthorized' });
    expect(stream.statusCode).toBe(401);
    expect(stream.json()).toEqual({ error: 'unauthorized' });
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
