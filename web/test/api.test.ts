import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  API_PATHS,
  ApiError,
  api,
  availabilityPath,
  genresPath,
  homePath,
  itemEventsPath,
  libraryItemsPath,
  libraryRequestPath,
  listItemPath,
  listPath,
  listsPath,
  loginPath,
  logoutPath,
  mePath,
  movieListPath,
  moviePath,
  peoplePath,
  playbackStartPath,
  removalPreviewPath,
  releasesPath,
  searchPath,
  subtitleListPath,
  subtitleOffsetPath,
  subtitleRetryPath,
  subtitleUrl,
  upgradePath,
  watchedPath,
} from '../src/lib/api';
import { onSessionExpired } from '../src/lib/session';

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

/** Stub the global fetch and record how the client called it. */
function stubFetch(body: unknown, status = 200): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api paths', () => {
  it('keeps every path relative to the same origin', () => {
    const paths = [
      ...Object.values(API_PATHS),
      movieListPath({}),
      searchPath('hope'),
      peoplePath('song'),
      moviePath(603),
      playbackStartPath(7),
      availabilityPath(603),
      releasesPath(603),
      subtitleListPath(7),
      subtitleUrl(7, 3, -500),
      subtitleOffsetPath(7, 3),
      subtitleRetryPath(7),
      itemEventsPath(7),
      removalPreviewPath(7),
      upgradePath(7),
      watchedPath,
      listsPath,
      listPath(2),
      listItemPath(2, 7),
    ];
    for (const path of paths) {
      expect(path.startsWith('/api/'), path).toBe(true);
    }
  });

  it('exposes the documented endpoints', () => {
    expect(loginPath).toBe('/api/auth/login');
    expect(logoutPath).toBe('/api/auth/logout');
    expect(mePath).toBe('/api/auth/me');
    expect(homePath).toBe('/api/catalog/home');
    expect(genresPath).toBe('/api/catalog/genres');
  });

  it('builds movie list queries, always with a page', () => {
    expect(movieListPath({})).toBe('/api/catalog/movies?page=1');
    expect(movieListPath({ page: 2 })).toBe('/api/catalog/movies?page=2');
    expect(movieListPath({ genreId: 53, originCountry: 'KR' })).toBe(
      '/api/catalog/movies?genreId=53&originCountry=KR&page=1',
    );
  });

  it('reaches the Korean thriller example', () => {
    const path = movieListPath({ genreId: 53, originCountry: 'KR' });
    expect(path).toContain('genreId=53');
    expect(path).toContain('originCountry=KR');
  });

  it('builds the year range and people filters (T2)', () => {
    expect(
      movieListPath({
        yearFrom: 2000,
        yearTo: 2024,
        castId: 17279,
        directorId: 138,
        page: 2,
      }),
    ).toBe(
      '/api/catalog/movies?yearFrom=2000&yearTo=2024' +
        '&castId=17279&directorId=138&page=2',
    );
  });

  it('leaves unset filters out of the movie list query', () => {
    expect(movieListPath({ yearFrom: null, castId: null })).toBe(
      '/api/catalog/movies?page=1',
    );
  });

  it('builds the people search path (T2)', () => {
    expect(peoplePath('song kang-ho')).toBe(
      '/api/catalog/people?q=song%20kang-ho',
    );
  });

  it('encodes search terms', () => {
    expect(searchPath('hope 2026 & co')).toBe(
      '/api/catalog/search?q=hope%202026%20%26%20co',
    );
  });

  it('builds movie detail paths', () => {
    expect(moviePath(603)).toBe('/api/catalog/movie/603');
  });

  it('adds the library and playback endpoints', () => {
    expect(libraryItemsPath).toBe('/api/library/items');
    expect(libraryRequestPath).toBe('/api/library/request');
    expect(availabilityPath(603)).toBe('/api/library/availability?tmdbId=603');
    expect(playbackStartPath(7)).toBe('/api/playback/7/start');
  });

  it('builds the advanced-download release list path (S1)', () => {
    expect(releasesPath(603)).toBe('/api/library/releases?tmdbId=603');
  });

  it('builds the per-item activity log path (T17)', () => {
    expect(itemEventsPath(7)).toBe('/api/library/7/events');
  });

  it('builds the list endpoints (S1: named library segments)', () => {
    expect(listsPath).toBe('/api/lists');
    expect(listPath(2)).toBe('/api/lists/2');
    expect(listItemPath(2, 7)).toBe('/api/lists/2/items/7');
  });

  it('builds the subtitle endpoints with a cache-busting offset', () => {
    expect(subtitleListPath(7)).toBe('/api/subtitles/7');
    expect(subtitleUrl(7, 3, 0)).toBe('/api/subtitles/7/3.vtt?v=0');
    expect(subtitleUrl(7, 3, -500)).toBe('/api/subtitles/7/3.vtt?v=-500');
    expect(subtitleUrl(7, 3, 1500)).toBe('/api/subtitles/7/3.vtt?v=1500');
    expect(subtitleOffsetPath(7, 3)).toBe('/api/subtitles/7/3/offset');
  });
});

describe('api client', () => {
  it('searches people for the browse typeahead (T2)', async () => {
    const calls = stubFetch({
      results: [
        {
          id: 17279,
          name: 'Song Kang-ho',
          knownForDepartment: 'Acting',
          profilePath: '/song.jpg',
        },
      ],
    });
    const people = await api.searchPeople('song');
    expect(people.results).toHaveLength(1);
    expect(people.results[0].id).toBe(17279);
    expect(calls[0].url).toBe('/api/catalog/people?q=song');
    expect(calls[0].init?.credentials).toBe('same-origin');
  });
  it('reads the library as a same-origin list', async () => {
    const calls = stubFetch({ items: [] });
    await expect(api.libraryItems()).resolves.toEqual({ items: [] });
    expect(calls[0].url).toBe('/api/library/items');
    expect(calls[0].init?.credentials).toBe('same-origin');
  });

  it('checks availability by tmdb id', async () => {
    const calls = stubFetch({ available: true, candidates: [] });
    const availability = await api.availability(603);
    expect(availability.available).toBe(true);
    expect(calls[0].url).toBe('/api/library/availability?tmdbId=603');
  });

  it('reads the activity log of an item bypassing the cache (T17)', async () => {
    const calls = stubFetch({ events: [] });
    await expect(api.itemEvents(7)).resolves.toEqual({ events: [] });
    expect(calls[0].url).toBe('/api/library/7/events');
    expect(calls[0].init?.credentials).toBe('same-origin');
    expect(calls[0].init?.cache).toBe('no-store');
  });

  it('requests a download with only the tmdb id by default', async () => {
    const calls = stubFetch({ item: { id: 3 } });
    await api.requestDownload({ tmdbId: 603 });
    expect(calls[0].url).toBe('/api/library/request');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ tmdbId: 603 });
  });

  it('sends the chosen release id with a download request (S1)', async () => {
    const calls = stubFetch({ item: { id: 3 } });
    await api.requestDownload({ tmdbId: 603, releaseId: 'fff666' });
    expect(calls[0].url).toBe('/api/library/request');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      tmdbId: 603,
      releaseId: 'fff666',
    });
  });

  it('reads the release list of one movie bypassing the cache (S1)', async () => {
    const calls = stubFetch({ releases: [] });
    await expect(api.releases(603)).resolves.toEqual({ releases: [] });
    expect(calls[0].url).toBe('/api/library/releases?tmdbId=603');
    expect(calls[0].init?.cache).toBe('no-store');
  });

  it('starts playback with the detected capabilities', async () => {
    const calls = stubFetch({
      streamUrl: '/api/playback/7/stream/master.m3u8',
    });
    const stream = await api.startPlayback(7, { hevc: true, ac3: false });
    expect(stream.streamUrl).toBe('/api/playback/7/stream/master.m3u8');
    expect(calls[0].url).toBe('/api/playback/7/start');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      capabilities: { hevc: true, ac3: false },
    });
  });

  it('reports how the backend will deliver the stream (T9d)', async () => {
    stubFetch({ streamUrl: '/api/playback/7/file', delivery: 'direct' });
    const stream = await api.startPlayback(7);
    expect(stream).toEqual({
      streamUrl: '/api/playback/7/file',
      delivery: 'direct',
    });
  });

  it('renegotiates with the chosen audio stream (S2)', async () => {
    const calls = stubFetch({
      streamUrl: '/api/playback/7/stream/master.m3u8?AudioStreamIndex=2',
      delivery: 'hls',
      audioTracks: [{ index: 2, label: 'Español AC-3 5.1' }],
      selectedAudioIndex: 2,
    });

    const stream = await api.startPlayback(7, { hevc: true, ac3: true }, 2);

    expect(calls[0].url).toBe('/api/playback/7/start');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      capabilities: { hevc: true, ac3: true },
      audioStreamIndex: 2,
    });
    expect(stream.selectedAudioIndex).toBe(2);
    expect(stream.audioTracks).toHaveLength(1);
  });

  it('leaves the index out when no track was chosen (S2)', async () => {
    const calls = stubFetch({ streamUrl: '/api/playback/7/file' });

    await api.startPlayback(7, undefined, undefined);

    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      capabilities: {},
    });
  });

  it('keeps the backend error code on a failed call', async () => {
    stubFetch({ error: 'not_found' }, 404);
    const failure = await api.startPlayback(7).catch((error) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(404);
    expect(failure.code).toBe('not_found');
  });

  it('lists the subtitle tracks of an item', async () => {
    const calls = stubFetch({ tracks: [] });
    await expect(api.listSubtitles(7)).resolves.toEqual({ tracks: [] });
    expect(calls[0].url).toBe('/api/subtitles/7');
    expect(calls[0].init?.credentials).toBe('same-origin');
  });

  it('lists subtitle tracks bypassing the HTTP cache (L31)', async () => {
    const calls = stubFetch({ tracks: [] });
    await api.listSubtitles(7);
    expect(calls[0].url).toBe('/api/subtitles/7');
    expect(calls[0].init?.cache).toBe('no-store');
  });

  it('fetches the WebVTT text itself, never from a cache (L31)', async () => {
    const calls: FetchCall[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola', {
          status: 200,
        });
      }),
    );
    const text = await api.fetchSubtitleVtt(7, 3, 0);
    expect(text.startsWith('WEBVTT')).toBe(true);
    expect(calls[0].url).toBe('/api/subtitles/7/3.vtt?v=0');
    expect(calls[0].init?.cache).toBe('no-store');
    expect(calls[0].init?.credentials).toBe('same-origin');
  });

  it('reports a failed WebVTT fetch as an ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    );
    await expect(api.fetchSubtitleVtt(7, 3, 0)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('stores a track offset with a PUT', async () => {
    const calls = stubFetch({ offsetMs: -500 });
    const stored = await api.setSubtitleOffset(7, 3, -500);
    expect(stored).toEqual({ offsetMs: -500 });
    expect(calls[0].url).toBe('/api/subtitles/7/3/offset');
    expect(calls[0].init?.method).toBe('PUT');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ offsetMs: -500 });
  });

  it('asks the backend to search subtitles again', async () => {
    const calls: FetchCall[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(null, { status: 204 });
      }),
    );

    await expect(api.retrySubtitles(7)).resolves.toBeUndefined();

    expect(calls[0].url).toBe('/api/subtitles/7/retry');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.credentials).toBe('same-origin');
  });

  it('surfaces a retry failure with its status', async () => {
    stubFetch({ error: 'not_found' }, 404);
    const failure = await api.retrySubtitles(7).catch((error) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(404);
    expect(failure.code).toBe('not_found');
  });
});

describe('library membership and removal (S6, S7)', () => {
  it('adds a movie to the library with a POST of its TMDB id', async () => {
    const calls = stubFetch({ item: { id: 1 } });
    const res = await api.addToLibrary(603);
    expect(res).toEqual({ item: { id: 1 } });
    expect(calls[0].url).toBe('/api/library/items');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ tmdbId: 603 });
  });

  it('asks for the removal preview of one item', async () => {
    const preview = {
      video: { sizeBytes: 10 },
      tracks: [],
    };
    const calls = stubFetch({ preview });
    await expect(api.removalPreview(7)).resolves.toEqual({ preview });
    expect(calls[0].url).toBe('/api/library/7/removal');
  });

  it('removes an item with the chosen groups in the DELETE body', async () => {
    const selection = {
      deleteVideo: true,
      deleteDownloadedSubtitles: true,
      deleteAiSubtitles: false,
    };
    const calls = stubFetch({
      item: { id: 7 },
      removal: { archived: true, keptTrackIds: [3], deletedTrackIds: [1, 2], deletedVideo: true },
    });

    const res = await api.removeItem(7, selection);

    expect(calls[0].url).toBe('/api/library/7');
    expect(calls[0].init?.method).toBe('DELETE');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(selection);
    expect(res?.removal.archived).toBe(true);
  });

  it('keeps the plain DELETE without options for a full removal', async () => {
    const calls: FetchCall[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(null, { status: 204 });
      }),
    );

    await expect(api.removeItem(7)).resolves.toBeUndefined();

    expect(calls[0].url).toBe('/api/library/7');
    expect(calls[0].init?.method).toBe('DELETE');
    expect(calls[0].init?.body).toBeUndefined();
  });
});

describe('session expiry', () => {
  it('tells the app shell when a call answers 401', async () => {
    stubFetch({ error: 'unauthorized' }, 401);
    const expiries: number[] = [];
    const stop = onSessionExpired(() => expiries.push(1));
    await expect(api.libraryItems()).rejects.toBeInstanceOf(ApiError);
    stop();
    expect(expiries).toHaveLength(1);
  });

  it('leaves a wrong login password to the login screen', async () => {
    stubFetch({ error: 'invalid_password' }, 401);
    const expiries: number[] = [];
    const stop = onSessionExpired(() => expiries.push(1));
    await expect(api.login('nope')).rejects.toBeInstanceOf(ApiError);
    stop();
    expect(expiries).toHaveLength(0);
  });
});

describe('look for a better version (S8) and watched (S19)', () => {
  it('posts to the upgrade endpoint of one item', async () => {
    const calls = stubFetch({ upgraded: false, reason: 'no_better_release' });

    const body = await api.upgradeItem(7);

    expect(upgradePath(7)).toBe('/api/library/7/upgrade');
    expect(calls[0].url).toBe('/api/library/7/upgrade');
    expect(calls[0].init?.method).toBe('POST');
    expect(body).toEqual({ upgraded: false, reason: 'no_better_release' });
  });

  it('posts the chosen release when replacing the current file (T2)', async () => {
    const calls = stubFetch({ upgraded: true, item: { id: 7 } });

    await api.upgradeItem(7, 'fff666');

    expect(calls[0].url).toBe('/api/library/7/upgrade');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      releaseId: 'fff666',
    });
  });

  it('lists the watched TMDB ids without a stale cache', async () => {
    const calls = stubFetch({ tmdbIds: [603] });

    const watched = await api.watchedIds();

    expect(watchedPath).toBe('/api/library/watched');
    expect(calls[0].url).toBe('/api/library/watched');
    expect(calls[0].init?.cache).toBe('no-store');
    expect(watched.tmdbIds).toEqual([603]);
  });

  it('marks and unmarks a movie', async () => {
    const marked = stubFetch({ tmdbId: 603, watchedAt: 1 });

    await api.markWatched(603);

    expect(marked[0].url).toBe('/api/library/watched');
    expect(marked[0].init?.method).toBe('POST');
    expect(JSON.parse(String(marked[0].init?.body))).toEqual({ tmdbId: 603 });

    vi.unstubAllGlobals();
    const cleared = stubFetch(undefined, 204);

    await api.unmarkWatched(603);

    expect(cleared[0].url).toBe('/api/library/watched/603');
    expect(cleared[0].init?.method).toBe('DELETE');
  });
});

describe('lists api client (S1/S3)', () => {
  it('reads the lists without a stale cache', async () => {
    const calls = stubFetch({
      lists: [{ id: 1, name: 'koreanas', createdAt: 1 }],
    });

    const result = await api.lists();

    expect(calls[0].url).toBe('/api/lists');
    expect(calls[0].init?.cache).toBe('no-store');
    expect(result.lists).toEqual([
      { id: 1, name: 'koreanas', createdAt: 1 },
    ]);
  });

  it('creates a list with the trimmed name in the body', async () => {
    const calls = stubFetch({ list: { id: 1, name: 'koreanas', createdAt: 1 } });

    const created = await api.createList('koreanas');

    expect(calls[0].url).toBe('/api/lists');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      name: 'koreanas',
    });
    expect(created.list).toMatchObject({ id: 1, name: 'koreanas' });
  });

  it('renames a list with PATCH', async () => {
    const calls = stubFetch({ list: { id: 2, name: 'AUN NO SALEN', createdAt: 1 } });

    const renamed = await api.renameList(2, 'AUN NO SALEN');

    expect(calls[0].url).toBe('/api/lists/2');
    expect(calls[0].init?.method).toBe('PATCH');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      name: 'AUN NO SALEN',
    });
    expect(renamed.list).toMatchObject({ id: 2, name: 'AUN NO SALEN' });
  });

  it('deletes a list', async () => {
    const calls = stubFetch(undefined, 204);

    await api.deleteList(2);

    expect(calls[0].url).toBe('/api/lists/2');
    expect(calls[0].init?.method).toBe('DELETE');
  });

  it('toggles a movie membership idempotently', async () => {
    const added = stubFetch(undefined, 204);

    await api.addToList(2, 7);

    expect(added[0].url).toBe('/api/lists/2/items/7');
    expect(added[0].init?.method).toBe('PUT');

    vi.unstubAllGlobals();
    const removed = stubFetch(undefined, 204);

    await api.removeFromList(2, 7);

    expect(removed[0].url).toBe('/api/lists/2/items/7');
    expect(removed[0].init?.method).toBe('DELETE');
  });
});
