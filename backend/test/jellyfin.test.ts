import { describe, it, expect } from 'vitest';
import {
  createJellyfin,
  JellyfinError,
  JellyfinUnavailableError,
  type JellyfinFetch,
} from '../src/jellyfin.js';

const BASE = 'http://jellyfin.test:8096/';
const KEY = 'secret-key';

interface Call {
  url: string;
  init?: RequestInit;
}

function fakeFetch(
  status: number,
  body?: unknown,
): { calls: Call[]; fetch: JellyfinFetch } {
  const calls: Call[] = [];
  const fetch: JellyfinFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
    });
  };
  return { calls, fetch };
}

function authHeaders(call: Call): Record<string, string> {
  return (call.init?.headers ?? {}) as Record<string, string>;
}

describe('refreshLibrary', () => {
  it('POSTs /Library/Refresh with both auth headers', async () => {
    const { calls, fetch } = fakeFetch(204);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await jellyfin.refreshLibrary();

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://jellyfin.test:8096/Library/Refresh');
    expect(calls[0].init?.method).toBe('POST');
    // Jellyfin 12 accepts only the MediaBrowser Authorization header.
    expect(authHeaders(calls[0])).toEqual({
      Authorization: `MediaBrowser Token="${KEY}"`,
    });
  });

  it('wraps a non-2xx answer in JellyfinError', async () => {
    const { fetch } = fakeFetch(500);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    const promise = jellyfin.refreshLibrary();

    await expect(promise).rejects.toBeInstanceOf(JellyfinError);
    await expect(promise).rejects.toMatchObject({ status: 500 });
  });

  it('throws JellyfinUnavailableError without an API key', async () => {
    const { calls, fetch } = fakeFetch(204);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: '', fetch });

    await expect(jellyfin.refreshLibrary()).rejects.toBeInstanceOf(
      JellyfinUnavailableError,
    );
    expect(calls).toHaveLength(0);
  });
});

describe('findMovieByTmdbId', () => {
  it('finds a movie whose Jellyfin name differs from the app title (L53)', async () => {
    const { fetch } = fakeFetch(200, {
      Items: [
        { Id: 'x1', Name: 'Dollhouse', ProviderIds: { Tmdb: '1404791' } },
        { Id: 'x2', Name: 'Other', ProviderIds: { Tmdb: '5' } },
      ],
    });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    const found = await jellyfin.findMovieByTmdbId(
      1404791,
      'Las malditas (Dollhouse)',
    );

    expect(found).toEqual({ id: 'x1', name: 'Dollhouse', tmdbId: '1404791' });
  });

  it('searches movies by title and matches ProviderIds.Tmdb', async () => {
    const { calls, fetch } = fakeFetch(200, {
      Items: [
        { Id: 'other', Name: 'Hope 2', ProviderIds: { Tmdb: '999' } },
        { Id: 'abc123', Name: 'Hope', ProviderIds: { Tmdb: '603' } },
      ],
    });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    const found = await jellyfin.findMovieByTmdbId(603, 'Hope 2026');

    expect(found).toEqual({ id: 'abc123', name: 'Hope', tmdbId: '603' });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe('http://jellyfin.test:8096/Items');
    expect(url.searchParams.get('recursive')).toBe('true');
    expect(url.searchParams.get('includeItemTypes')).toBe('Movie');
    expect(url.searchParams.get('fields')).toBe('ProviderIds');
    // The title is NOT used: Jellyfin names the movie in its own metadata
    // language, so the app's (TMDB, Spanish) title can find nothing (L53).
    expect(url.searchParams.get('searchTerm')).toBeNull();
    expect(authHeaders(calls[0])).toMatchObject({
      Authorization: `MediaBrowser Token="${KEY}"`,
    });
  });

  it('returns null when no item carries that TMDB id', async () => {
    const { fetch } = fakeFetch(200, {
      Items: [{ Id: 'other', Name: 'Hope 2', ProviderIds: { Tmdb: '999' } }],
    });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.findMovieByTmdbId(603, 'Hope')).resolves.toBeNull();
  });

  it('returns null for an unexpected response shape', async () => {
    const { fetch } = fakeFetch(200, { Items: 'nope' });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.findMovieByTmdbId(603, 'Hope')).resolves.toBeNull();
  });

  it('wraps a non-2xx answer in JellyfinError', async () => {
    const { fetch } = fakeFetch(401);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(
      jellyfin.findMovieByTmdbId(603, 'Hope'),
    ).rejects.toBeInstanceOf(JellyfinError);
  });

  it('throws JellyfinUnavailableError without an API key', async () => {
    const { calls, fetch } = fakeFetch(200, { Items: [] });
    const jellyfin = createJellyfin({ baseUrl: BASE, fetch });

    await expect(
      jellyfin.findMovieByTmdbId(603, 'Hope'),
    ).rejects.toBeInstanceOf(JellyfinUnavailableError);
    expect(calls).toHaveLength(0);
  });
});

describe('ensureStreamingSettings', () => {
  const SETTINGS = { transcodePath: '/transcode' };

  it('POSTs the merged encoding config when a setting differs', async () => {
    const calls: Call[] = [];
    const current = {
      TranscodingTempPath: '/config/cache/transcodes',
      EnableThrottling: false,
      EnableSegmentDeletion: true,
      HardwareAccelerationType: 'nvenc',
    };
    const fetch: JellyfinFetch = async (url, init) => {
      calls.push({ url, init });
      return init?.method === 'POST'
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify(current), { status: 200 });
    };
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.ensureStreamingSettings(SETTINGS)).resolves.toBe(
      true,
    );

    expect(calls).toHaveLength(2);
    expect(calls[1].url).toBe(
      'http://jellyfin.test:8096/System/Configuration/encoding',
    );
    expect(calls[1].init?.method).toBe('POST');
    // Unrelated settings are preserved; only the three Cinema needs change.
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({
      TranscodingTempPath: '/transcode',
      EnableThrottling: true,
      // Segment deletion slows the first segments by ~2 s (L21).
      EnableSegmentDeletion: false,
      HardwareAccelerationType: 'nvenc',
    });
  });

  it('does not POST when the settings already match', async () => {
    const { calls, fetch } = fakeFetch(200, {
      TranscodingTempPath: '/transcode',
      EnableThrottling: true,
      EnableSegmentDeletion: false,
    });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.ensureStreamingSettings(SETTINGS)).resolves.toBe(
      false,
    );
    expect(calls).toHaveLength(1);
  });
});

describe('playbackInfo', () => {
  const SOURCE = {
    TranscodingUrl: '/videos/jf1/master.m3u8?DeviceId=tv1',
    DirectStreamUrl: '/videos/jf1/stream?static=true',
    Container: 'mov,mp4,m4a,3gp,3g2,mj2',
    Id: 'ms1',
    MediaStreams: [
      { Type: 'Video', Codec: 'h264', BitDepth: 8, Profile: 'High' },
      { Type: 'Audio', Codec: 'aac' },
    ],
  };

  function infoFetch(body: unknown): { calls: Call[]; fetch: JellyfinFetch } {
    const calls: Call[] = [];
    const fetch: JellyfinFetch = async (url, init) => {
      calls.push({ url, init });
      const path = new URL(url).pathname;
      if (path === '/Users') {
        return new Response(
          JSON.stringify([
            { Id: 'admin-user', Policy: { IsAdministrator: true } },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(body), { status: 200 });
    };
    return { calls, fetch };
  }

  it('returns the media source streams the delivery decision needs', async () => {
    const { fetch } = infoFetch({ MediaSources: [SOURCE] });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    const source = await jellyfin.playbackInfo('jf1', {});

    expect(source).toMatchObject({
      transcodingUrl: '/videos/jf1/master.m3u8?DeviceId=tv1',
      directStreamUrl: '/videos/jf1/stream?static=true',
      container: 'mov,mp4,m4a,3gp,3g2,mj2',
      mediaSourceId: 'ms1',
      videoCodec: 'h264',
      videoBitDepth: 8,
      videoProfile: 'High',
      audioCodec: 'aac',
    });
  });

  it('picks the first video and the first audio stream', async () => {
    const { fetch } = infoFetch({
      MediaSources: [
        {
          ...SOURCE,
          MediaStreams: [
            { Type: 'Audio', Codec: 'ac3' },
            { Type: 'Video', Codec: 'hevc', BitDepth: 10, Profile: 'Main 10' },
            { Type: 'Audio', Codec: 'dts' },
            { Type: 'Video', Codec: 'mjpeg', BitDepth: 8, Profile: 'High' },
          ],
        },
      ],
    });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    const source = await jellyfin.playbackInfo('jf1', {});

    expect(source.videoCodec).toBe('hevc');
    expect(source.videoBitDepth).toBe(10);
    expect(source.videoProfile).toBe('Main 10');
    expect(source.audioCodec).toBe('ac3');
  });

  it('survives a payload without media streams', async () => {
    const { fetch } = infoFetch({ MediaSources: [{ Container: 'mkv' }] });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    const source = await jellyfin.playbackInfo('jf1', {});

    expect(source).toMatchObject({
      container: 'mkv',
      mediaSourceId: '',
      videoCodec: '',
      videoBitDepth: 0,
      videoProfile: '',
      audioCodec: '',
      audioStreams: [],
    });
  });
});

describe('playbackInfo audio streams (S2)', () => {
  const MULTI = {
    TranscodingUrl: '/videos/jf1/master.m3u8?DeviceId=tv1',
    Container: 'mkv',
    Id: 'ms1',
    MediaStreams: [
      { Type: 'Video', Index: 0, Codec: 'h264', BitDepth: 8, Profile: 'High' },
      {
        Type: 'Audio',
        Index: 1,
        Codec: 'aac',
        Channels: 2,
        Language: 'eng',
        DisplayTitle: 'English AAC - Stereo',
        IsDefault: true,
      },
      {
        Type: 'Audio',
        Index: 2,
        Codec: 'ac3',
        Channels: 6,
        Language: 'spa',
        Title: 'Español AC-3 5.1',
      },
    ],
  };

  function infoFetch(body: unknown): { calls: Call[]; fetch: JellyfinFetch } {
    const calls: Call[] = [];
    const fetch: JellyfinFetch = async (url, init) => {
      calls.push({ url, init });
      const path = new URL(url).pathname;
      if (path === '/Users') {
        return new Response(
          JSON.stringify([
            { Id: 'admin-user', Policy: { IsAdministrator: true } },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(body), { status: 200 });
    };
    return { calls, fetch };
  }

  it('lists every audio stream of the media source', async () => {
    const { fetch } = infoFetch({ MediaSources: [MULTI] });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    const source = await jellyfin.playbackInfo('jf1', {});

    expect(source.audioStreams).toEqual([
      {
        index: 1,
        language: 'eng',
        title: '',
        displayTitle: 'English AAC - Stereo',
        codec: 'aac',
        channels: 2,
        isDefault: true,
      },
      {
        index: 2,
        language: 'spa',
        title: 'Español AC-3 5.1',
        displayTitle: '',
        codec: 'ac3',
        channels: 6,
        isDefault: false,
      },
    ]);
  });

  it('sends AudioStreamIndex only when one was requested', async () => {
    const { calls, fetch } = infoFetch({ MediaSources: [MULTI] });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await jellyfin.playbackInfo('jf1', {});
    await jellyfin.playbackInfo('jf1', {}, 2);

    const bodies = calls
      .filter((call) => call.url.includes('/PlaybackInfo'))
      .map((call) => JSON.parse(String(call.init?.body)) as Record<string, unknown>);
    expect(bodies[0]).not.toHaveProperty('AudioStreamIndex');
    expect(bodies[1].AudioStreamIndex).toBe(2);
  });

  it('names the media source, without which Jellyfin ignores the index', async () => {
    // Jellyfin 12: `AudioStreamIndex` only counts next to `MediaSourceId`.
    const bodies: Record<string, unknown>[] = [];
    const fetch: JellyfinFetch = async (url, init) => {
      if (url.endsWith('/Users')) {
        return new Response(JSON.stringify([{ Id: 'u1' }]), { status: 200 });
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      const index = body.MediaSourceId === 'ms1' ? body.AudioStreamIndex : 1;
      const source = {
        ...MULTI,
        TranscodingUrl: `/videos/jf1/master.m3u8?AudioStreamIndex=${index}`,
      };
      return new Response(JSON.stringify({ MediaSources: [source] }), {
        status: 200,
      });
    };
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    const chosen = await jellyfin.playbackInfo('jf1', {}, 2);
    expect(chosen.transcodingUrl).toContain('AudioStreamIndex=2');
    expect(bodies.at(-1)).toMatchObject({
      AudioStreamIndex: 2,
      MediaSourceId: 'ms1',
    });

    // No choice, or an index the file does not have: one plain request each.
    bodies.length = 0;
    await jellyfin.playbackInfo('jf1', {});
    await jellyfin.playbackInfo('jf1', {}, 9);
    expect(bodies).toHaveLength(2);
    for (const body of bodies) expect(body).not.toHaveProperty('MediaSourceId');
  });
});

describe('openStaticStream', () => {
  const BYTES = new Uint8Array([1, 2, 3]);

  function streamFetch(): { calls: Call[]; fetch: JellyfinFetch } {
    const calls: Call[] = [];
    const fetch: JellyfinFetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(BYTES, {
        status: 206,
        headers: { 'content-range': 'bytes 0-2/3' },
      });
    };
    return { calls, fetch };
  }

  it('GETs the static stream with auth, mediaSourceId and Range', async () => {
    const { calls, fetch } = streamFetch();
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });
    const controller = new AbortController();

    const res = await jellyfin.openStaticStream('jf1', 'ms1', {
      range: 'bytes=0-2',
      signal: controller.signal,
    });

    expect(res.status).toBe(206);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe(
      'http://jellyfin.test:8096/Videos/jf1/stream',
    );
    expect(url.searchParams.get('static')).toBe('true');
    expect(url.searchParams.get('mediaSourceId')).toBe('ms1');
    // Jellyfin 12 rejects ?api_key=: the key travels only in the header.
    expect(url.searchParams.get('api_key')).toBeNull();
    expect(authHeaders(calls[0])).toEqual({
      Authorization: `MediaBrowser Token="${KEY}"`,
      Range: 'bytes=0-2',
    });
    expect(calls[0].init?.signal).toBe(controller.signal);
  });

  it('omits Range and the signal when they are not given', async () => {
    const { calls, fetch } = streamFetch();
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await jellyfin.openStaticStream('jf1', 'ms1');

    expect(authHeaders(calls[0])).toEqual({
      Authorization: `MediaBrowser Token="${KEY}"`,
    });
    expect(calls[0].init?.signal).toBeUndefined();
  });

  it('returns the upstream status untouched for the caller to map', async () => {
    const fetch: JellyfinFetch = async () =>
      new Response(null, { status: 416 });
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(
      jellyfin.openStaticStream('jf1', 'ms1'),
    ).resolves.toMatchObject({ status: 416 });
  });

  it('throws JellyfinUnavailableError without an API key', async () => {
    const { calls, fetch } = streamFetch();
    const jellyfin = createJellyfin({ baseUrl: BASE, fetch });

    await expect(
      jellyfin.openStaticStream('jf1', 'ms1'),
    ).rejects.toBeInstanceOf(JellyfinUnavailableError);
    expect(calls).toHaveLength(0);
  });
});

describe('transcodeActive', () => {
  it('GETs /Sessions and reports true while any session transcodes', async () => {
    const { calls, fetch } = fakeFetch(200, [
      {
        Id: 'a',
        PlayState: { PlayMethod: 'Transcode' },
        TranscodingInfo: { TranscodeReasons: ['VideoCodecNotSupported'] },
      },
      { Id: 'b', PlayState: { PlayMethod: 'DirectPlay' } },
    ]);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.transcodeActive()).resolves.toBe(true);
    expect(calls[0].url).toBe('http://jellyfin.test:8096/Sessions');
    expect(authHeaders(calls[0])).toEqual({
      Authorization: `MediaBrowser Token="${KEY}"`,
    });
  });

  it('reports true for a session-level TranscodingInfo alone', async () => {
    const { fetch } = fakeFetch(200, [
      {
        Id: 'a',
        PlayState: { PlayMethod: 'DirectStream' },
        TranscodingInfo: { TranscodeReasons: ['AudioCodecNotSupported'] },
      },
    ]);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.transcodeActive()).resolves.toBe(true);
  });

  it('reports true for PlayState.PlayMethod = Transcode alone', async () => {
    const { fetch } = fakeFetch(200, [
      { Id: 'a', PlayState: { PlayMethod: 'Transcode' } },
    ]);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.transcodeActive()).resolves.toBe(true);
  });

  it('reports false for direct play and empty transcode reasons', async () => {
    const { fetch } = fakeFetch(200, [
      { Id: 'a', PlayState: { PlayMethod: 'DirectPlay' } },
      {
        Id: 'b',
        PlayState: { PlayMethod: 'DirectStream' },
        TranscodingInfo: { TranscodeReasons: [] },
      },
    ]);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.transcodeActive()).resolves.toBe(false);
  });

  it('reports false when the payload carries no sessions at all', async () => {
    const { fetch } = fakeFetch(200, []);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.transcodeActive()).resolves.toBe(false);
  });

  it('tolerates lower-cased payload keys', async () => {
    const { fetch } = fakeFetch(200, [
      {
        playState: { playMethod: 'Transcode' },
      },
      {
        playState: { playMethod: 'DirectStream' },
        transcodingInfo: { transcodeReasons: ['AudioCodecNotSupported'] },
      },
    ]);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.transcodeActive()).resolves.toBe(true);
  });

  it('wraps a non-2xx answer in JellyfinError', async () => {
    const { fetch } = fakeFetch(500);
    const jellyfin = createJellyfin({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(jellyfin.transcodeActive()).rejects.toBeInstanceOf(
      JellyfinError,
    );
  });
});
