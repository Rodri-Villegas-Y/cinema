import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createTmdb, type FetchLike, type TmdbMovie } from '../src/tmdb.js';
import type { FastifyInstance } from 'fastify';

const BASE_URL = 'https://tmdb.test/3';
const API_KEY = 'test-key';

// --- TMDB fixtures (raw payloads, exactly as TMDB shapes them) -------------

const MATRIX_RAW = {
  id: 603,
  title: 'The Matrix',
  overview: 'A hacker learns the truth.',
  poster_path: '/matrix.jpg',
  backdrop_path: '/matrix-bd.jpg',
  vote_average: 8.2,
  release_date: '1999-03-31',
  original_language: 'en',
  adult: false,
  genre_ids: [28, 878],
};

const MATRIX_MAPPED: TmdbMovie = {
  id: 603,
  imdbId: null,
  title: 'The Matrix',
  year: 1999,
  overview: 'A hacker learns the truth.',
  posterPath: '/matrix.jpg',
  backdropPath: '/matrix-bd.jpg',
  genres: [],
  voteAverage: 8.2,
  releaseDate: '1999-03-31',
  originalLanguage: 'en',
  adult: false,
};

const PULP_FICTION_RAW = {
  id: 680,
  title: 'Pulp Fiction',
  overview: 'Hitmen, a boxer and a gangster.',
  poster_path: '/pulp.jpg',
  backdrop_path: null,
  vote_average: 8.5,
  release_date: '1994-09-10',
  original_language: 'en',
  adult: false,
  genre_ids: [53, 80],
};

const PULP_FICTION_MAPPED: TmdbMovie = {
  id: 680,
  imdbId: null,
  title: 'Pulp Fiction',
  year: 1994,
  overview: 'Hitmen, a boxer and a gangster.',
  posterPath: '/pulp.jpg',
  backdropPath: null,
  genres: [],
  voteAverage: 8.5,
  releaseDate: '1994-09-10',
  originalLanguage: 'en',
  adult: false,
};

/** TMDB credits `cast` rows, billed in `order`; only the top 10 survive. */
const MATRIX_CAST_RAW = [
  {
    id: 6384,
    name: 'Keanu Reeves',
    character: 'Neo',
    profile_path: '/keanu.jpg',
    order: 0,
    popularity: 30.1,
  },
  {
    id: 1896,
    name: 'Carrie-Anne Moss',
    character: 'Trinity',
    profile_path: '/moss.jpg',
    order: 1,
    popularity: 12.4,
  },
];

/** Only the crew rows with job `Director` are directors (S14). */
const MATRIX_CREW_RAW = [
  { id: 9340, name: 'Lana Wachowski', job: 'Director', department: 'Directing' },
  { id: 1091, name: 'Joel Silver', job: 'Producer', department: 'Production' },
  // The same person can be credited twice; the UI must not show it twice.
  { id: 9340, name: 'Lana Wachowski', job: 'Director', department: 'Directing' },
  { id: 9341, name: 'Lilly Wachowski', job: 'Director', department: 'Directing' },
  { id: 7771, name: 'Zach Staenberg', job: 'Editor', department: 'Editing' },
];

const MATRIX_DETAIL_RAW = {
  ...MATRIX_RAW,
  imdb_id: 'tt0133093',
  original_title: 'The Matrix',
  runtime: 136,
  genres: [
    { id: 28, name: 'Action' },
    { id: 878, name: 'Science Fiction' },
  ],
  credits: { cast: MATRIX_CAST_RAW, crew: MATRIX_CREW_RAW },
};

/** A detail payload with no original title, runtime nor credits block. */
const MATRIX_UNRATED_DETAIL_RAW = {
  ...MATRIX_RAW,
  imdb_id: 'tt0133093',
  runtime: 0,
  genres: [
    { id: 28, name: 'Action' },
    { id: 878, name: 'Science Fiction' },
  ],
};

/** 12 billed rows, sent by TMDB in billing order but stored reversed here. */
const MANY_CAST_RAW = Array.from({ length: 12 }, (_unused, order) => ({
  id: 2000 + order,
  name: `Actor ${order}`,
  character: `Role ${order}`,
  profile_path: `/actor-${order}.jpg`,
  order,
})).reverse();

/** TMDB `/search/person` row; the typeahead needs id, name, department. */
const SONG_KANG_HO_RAW = {
  id: 17279,
  name: 'Song Kang-ho',
  known_for_department: 'Acting',
  profile_path: '/song.jpg',
  popularity: 12.3,
};

// --- fake TMDB ------------------------------------------------------------

interface FakeResponse {
  status?: number;
  body?: unknown;
}

type Responder = (url: URL) => FakeResponse;

function pageOf(results: unknown[], page = 1): unknown {
  return { page, total_pages: 3, total_results: 60, results };
}

function defaultResponder(url: URL): FakeResponse {
  switch (url.pathname) {
    case '/3/genre/movie/list':
      return {
        body: {
          genres: [
            { id: 28, name: 'Action' },
            { id: 53, name: 'Thriller' },
          ],
        },
      };
    case '/3/discover/movie': {
      const page = Number(url.searchParams.get('page') ?? 1);
      return { body: pageOf([PULP_FICTION_RAW], page) };
    }
    case '/3/trending/movie/week':
      return { body: pageOf([MATRIX_RAW]) };
    case '/3/search/movie':
      return { body: pageOf([PULP_FICTION_RAW]) };
    case '/3/movie/603':
      return { body: MATRIX_DETAIL_RAW };
    case '/3/search/person':
      return {
        body: {
          page: 1,
          total_pages: 1,
          total_results: 1,
          results: [SONG_KANG_HO_RAW],
        },
      };
    default:
      return { status: 404, body: { status_message: 'not found' } };
  }
}

// --- app harness ---------------------------------------------------------

let db: Database.Database;
let app: FastifyInstance;
let calls: URL[];
let respond: Responder;
let now: number;

async function buildTestApp(
  tmdbOptions: { cacheTtlMs?: number } = {},
): Promise<void> {
  db = new Database(':memory:');
  migrate(db);
  calls = [];
  respond = defaultResponder;
  now = 1_000_000;

  const fetchImpl: FetchLike = async (input) => {
    const url = new URL(input);
    calls.push(url);
    const { status = 200, body = {} } = respond(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };

  const tmdb = createTmdb({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    fetch: fetchImpl,
    cacheTtlMs: tmdbOptions.cacheTtlMs,
    now: () => now,
  });
  app = buildApp({ auth: createAuth(db, 'secret123'), tmdb });
  await app.ready();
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

async function authedGet(url: string) {
  const token = await loginCookie();
  return app.inject({
    method: 'GET',
    url,
    headers: { cookie: `cinema_session=${token}` },
  });
}

function lastCall(): URL {
  return calls[calls.length - 1];
}

beforeEach(async () => {
  await buildTestApp();
});

afterEach(async () => {
  await app.close();
  db.close();
});

// --- tests --------------------------------------------------------------

describe('catalog auth', () => {
  const routes = [
    '/api/catalog/home',
    '/api/catalog/genres',
    '/api/catalog/movies',
    '/api/catalog/search?q=dune',
    '/api/catalog/people?q=song',
    '/api/catalog/movie/603',
  ];

  it('rejects every catalog route without a session cookie', async () => {
    for (const url of routes) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(401);
      expect(res.json(), url).toEqual({ error: 'unauthorized' });
    }
    expect(calls).toHaveLength(0);
  });

  it('rejects an unknown session cookie', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/catalog/home',
      headers: { cookie: 'cinema_session=not-a-real-token' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'unauthorized' });
    expect(calls).toHaveLength(0);
  });

  it('keeps /api/auth/* public', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'secret123' },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe('catalog routes', () => {
  it('returns mapped newOnDigital and trending rows', async () => {
    const res = await authedGet('/api/catalog/home');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      newOnDigital: [PULP_FICTION_MAPPED],
      trending: [MATRIX_MAPPED],
    });

    const digital = calls.find((u) => u.pathname === '/3/discover/movie');
    expect(digital?.searchParams.get('sort_by')).toBe('release_date.desc');
    expect(digital?.searchParams.get('with_release_type')).toBe('4');
    expect(digital?.searchParams.get('api_key')).toBe(API_KEY);
    expect(digital?.searchParams.get('language')).toBe('es-ES');
    expect(digital?.searchParams.get('include_adult')).toBe('false');

    const trending = calls.find((u) => u.pathname === '/3/trending/movie/week');
    expect(trending?.searchParams.get('api_key')).toBe(API_KEY);
  });

  it('returns genres', async () => {
    const res = await authedGet('/api/catalog/genres');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { id: 28, name: 'Action' },
      { id: 53, name: 'Thriller' },
    ]);
    expect(lastCall().pathname).toBe('/3/genre/movie/list');
  });

  it('forwards genreId, originCountry and page to discover', async () => {
    const res = await authedGet(
      '/api/catalog/movies?genreId=53&originCountry=kr&page=2',
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      page: 2,
      totalPages: 3,
      totalResults: 60,
      results: [PULP_FICTION_MAPPED],
    });

    const call = lastCall();
    expect(call.pathname).toBe('/3/discover/movie');
    expect(call.searchParams.get('with_genres')).toBe('53');
    expect(call.searchParams.get('with_origin_country')).toBe('KR');
    expect(call.searchParams.get('page')).toBe('2');
  });

  it('treats empty browse filters as absent', async () => {
    const res = await authedGet(
      '/api/catalog/movies?genreId=&originCountry=&page=',
    );
    expect(res.statusCode).toBe(200);
    const call = lastCall();
    expect(call.searchParams.has('with_genres')).toBe(false);
    expect(call.searchParams.has('with_origin_country')).toBe(false);
    // Page always defaults to the first page.
    expect(call.searchParams.get('page')).toBe('1');
  });

  it('forwards q to search', async () => {
    const res = await authedGet('/api/catalog/search?q=pulp+fiction');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      totalResults: 60,
      results: [PULP_FICTION_MAPPED],
    });
    const call = lastCall();
    expect(call.pathname).toBe('/3/search/movie');
    expect(call.searchParams.get('query')).toBe('pulp fiction');
  });

  it('rejects a search without q', async () => {
    const res = await authedGet('/api/catalog/search');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
  });

  it('maps movie detail including genre names', async () => {
    const res = await authedGet('/api/catalog/movie/603');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ...MATRIX_MAPPED,
      // The indexer searches by IMDb id (YTS has no tmdbId search type), so
      // the detail payload has to carry it.
      imdbId: 'tt0133093',
      genres: [
        { id: 28, name: 'Action' },
        { id: 878, name: 'Science Fiction' },
      ],
      // T3 keeps every list field above and adds the detail-only ones.
      originalTitle: 'The Matrix',
      runtime: 136,
      cast: [
        {
          id: 6384,
          name: 'Keanu Reeves',
          character: 'Neo',
          profilePath: '/keanu.jpg',
          order: 0,
        },
        {
          id: 1896,
          name: 'Carrie-Anne Moss',
          character: 'Trinity',
          profilePath: '/moss.jpg',
          order: 1,
        },
      ],
      originCountry: [],
      directors: [
        { id: 9340, name: 'Lana Wachowski' },
        { id: 9341, name: 'Lilly Wachowski' },
      ],
      // No `videos` block in this payload: no trailer (S20).
      trailerKey: null,
    });
    expect(lastCall().pathname).toBe('/3/movie/603');
  });

  it('rejects a non-numeric movie id', async () => {
    const res = await authedGet('/api/catalog/movie/abc');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
  });
});

describe('movie details (T3)', () => {
  /** Point every movie-details call at a chosen raw TMDB payload. */
  function detailResponder(body: unknown): void {
    respond = (url) =>
      url.pathname === '/3/movie/603'
        ? { body }
        : { status: 404, body: { status_message: 'not found' } };
  }

  it('maps origin_country into originCountry', async () => {
    detailResponder({ ...MATRIX_DETAIL_RAW, origin_country: ['KR', 'US'] });
    const res = await authedGet('/api/catalog/movie/603');
    expect(res.statusCode).toBe(200);
    expect(res.json().originCountry).toEqual(['KR', 'US']);
  });

  it('appends credits and videos to the single details request', async () => {
    const res = await authedGet('/api/catalog/movie/603');
    expect(res.statusCode).toBe(200);

    // One call, not a second one to /movie/603/credits (S14).
    expect(calls).toHaveLength(1);
    expect(calls[0].pathname).toBe('/3/movie/603');
    expect(calls[0].searchParams.get('append_to_response')).toBe(
      'credits,videos',
    );
    // Trailers are often missing in the UI language: ask for English too (S20).
    expect(calls[0].searchParams.get('include_video_language')).toBe(
      'es,en,null',
    );
    expect(calls[0].searchParams.get('api_key')).toBe(API_KEY);
    expect(calls[0].searchParams.get('language')).toBe('es-ES');
  });

  it('keeps the top 10 cast members in TMDB billing order', async () => {
    detailResponder({ ...MATRIX_DETAIL_RAW, credits: { cast: MANY_CAST_RAW } });
    const res = await authedGet('/api/catalog/movie/603');
    expect(res.statusCode).toBe(200);

    const cast = res.json().cast as { name: string; order: number }[];
    expect(cast).toHaveLength(10);
    expect(cast.map((member) => member.order)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
    expect(cast.map((member) => member.name)).toEqual([
      'Actor 0',
      'Actor 1',
      'Actor 2',
      'Actor 3',
      'Actor 4',
      'Actor 5',
      'Actor 6',
      'Actor 7',
      'Actor 8',
      'Actor 9',
    ]);
  });

  it('drops unusable cast and crew rows', async () => {
    detailResponder({
      ...MATRIX_DETAIL_RAW,
      credits: {
        cast: [
          { name: 'No id', character: 'Ghost' },
          { id: 4242, character: 'Nameless' },
          { id: 4243, name: 'Kept', character: 'Herself', order: 0 },
        ],
        crew: [
          { id: 5001, job: 'Director' },
          { id: 5002, name: 'Kept Director', job: 'Director' },
          { id: 5003, name: 'A Producer', job: 'Producer' },
        ],
      },
    });
    const res = await authedGet('/api/catalog/movie/603');
    expect(res.statusCode).toBe(200);
    expect(res.json().cast).toEqual([
      {
        id: 4243,
        name: 'Kept',
        character: 'Herself',
        profilePath: null,
        order: 0,
      },
    ]);
    expect(res.json().directors).toEqual([
      { id: 5002, name: 'Kept Director' },
    ]);
  });

  it('maps a payload without runtime, original title nor credits', async () => {
    detailResponder(MATRIX_UNRATED_DETAIL_RAW);
    const res = await authedGet('/api/catalog/movie/603');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ...MATRIX_MAPPED,
      imdbId: 'tt0133093',
      genres: [
        { id: 28, name: 'Action' },
        { id: 878, name: 'Science Fiction' },
      ],
      // `runtime: 0` is TMDB's "unknown", never a zero-minute film (S11).
      originalTitle: '',
      runtime: null,
      cast: [],
      originCountry: [],
      directors: [],
      trailerKey: null,
    });
  });

  describe('trailer (S20)', () => {
    const video = (overrides: Record<string, unknown>) => ({
      key: 'abc123XYZ_-',
      site: 'YouTube',
      type: 'Trailer',
      official: true,
      ...overrides,
    });
    async function trailerFor(results: unknown[]): Promise<unknown> {
      detailResponder({ ...MATRIX_DETAIL_RAW, videos: { results } });
      const res = await authedGet('/api/catalog/movie/603');
      expect(res.statusCode).toBe(200);
      return res.json().trailerKey;
    }

    it('exposes the key of the first official YouTube trailer', async () => {
      expect(
        await trailerFor([
          video({ key: 'unofficial01', official: false }),
          video({ key: 'official001' }),
          video({ key: 'official002' }),
        ]),
      ).toBe('official001');
    });

    it('falls back to an unofficial trailer when no official one exists', async () => {
      expect(
        await trailerFor([
          video({ key: 'teaser00001', type: 'Teaser' }),
          video({ key: 'unofficial01', official: false }),
        ]),
      ).toBe('unofficial01');
    });

    it('ignores teasers, clips and non-YouTube sites', async () => {
      expect(
        await trailerFor([
          video({ type: 'Teaser' }),
          video({ type: 'Clip' }),
          video({ site: 'Vimeo' }),
        ]),
      ).toBeNull();
    });

    it('ignores keys that are not plain YouTube ids', async () => {
      expect(
        await trailerFor([
          video({ key: 'a"onload="x' }),
          video({ key: '' }),
          video({ key: 42 }),
        ]),
      ).toBeNull();
    });

    it('is null for an empty videos block', async () => {
      expect(await trailerFor([])).toBeNull();
    });
  });

  it('maps a null runtime to null', async () => {
    detailResponder({ ...MATRIX_DETAIL_RAW, runtime: null });
    const res = await authedGet('/api/catalog/movie/603');
    expect(res.statusCode).toBe(200);
    expect(res.json().runtime).toBeNull();
  });
});

describe('browse filters (T2)', () => {
  it('forwards the year range as a primary-release-date window', async () => {
    const res = await authedGet('/api/catalog/movies?yearFrom=2000&yearTo=2024');
    expect(res.statusCode).toBe(200);

    const call = lastCall();
    expect(call.pathname).toBe('/3/discover/movie');
    expect(call.searchParams.get('primary_release_date.gte')).toBe('2000-01-01');
    expect(call.searchParams.get('primary_release_date.lte')).toBe('2024-12-31');
  });

  it('forwards castId as with_cast and directorId as with_crew', async () => {
    const res = await authedGet(
      '/api/catalog/movies?castId=17279&directorId=138',
    );
    expect(res.statusCode).toBe(200);

    const call = lastCall();
    expect(call.pathname).toBe('/3/discover/movie');
    expect(call.searchParams.get('with_cast')).toBe('17279');
    expect(call.searchParams.get('with_crew')).toBe('138');
  });

  it('sends every filter in one discover call', async () => {
    const res = await authedGet(
      '/api/catalog/movies?genreId=53&originCountry=KR&yearFrom=2000' +
        '&yearTo=2024&castId=17279&directorId=138&page=2',
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ page: 2 });

    const call = lastCall();
    expect(call.pathname).toBe('/3/discover/movie');
    expect(call.searchParams.get('with_genres')).toBe('53');
    expect(call.searchParams.get('with_origin_country')).toBe('KR');
    expect(call.searchParams.get('primary_release_date.gte')).toBe('2000-01-01');
    expect(call.searchParams.get('primary_release_date.lte')).toBe('2024-12-31');
    expect(call.searchParams.get('with_cast')).toBe('17279');
    expect(call.searchParams.get('with_crew')).toBe('138');
    expect(call.searchParams.get('page')).toBe('2');
  });

  it('treats empty year/cast/director filters as absent', async () => {
    const res = await authedGet(
      '/api/catalog/movies?yearFrom=&yearTo=&castId=&directorId=',
    );
    expect(res.statusCode).toBe(200);
    const call = lastCall();
    expect(call.searchParams.has('primary_release_date.gte')).toBe(false);
    expect(call.searchParams.has('primary_release_date.lte')).toBe(false);
    expect(call.searchParams.has('with_cast')).toBe(false);
    expect(call.searchParams.has('with_crew')).toBe(false);
  });

  it.each([
    '/api/catalog/movies?yearFrom=19',
    '/api/catalog/movies?yearFrom=20001',
    '/api/catalog/movies?yearFrom=abcd',
    '/api/catalog/movies?yearTo=20x4',
    '/api/catalog/movies?yearFrom=2020&yearTo=1999',
    '/api/catalog/movies?castId=abc',
    '/api/catalog/movies?castId=0',
    '/api/catalog/movies?directorId=-3',
    '/api/catalog/movies?directorId=1.5',
  ])('rejects %s without calling TMDB', async (url) => {
    const res = await authedGet(url);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
    expect(calls).toHaveLength(0);
  });

  it('accepts a single-sided year range', async () => {
    const from = await authedGet('/api/catalog/movies?yearFrom=2000');
    expect(from.statusCode).toBe(200);
    expect(lastCall().searchParams.get('primary_release_date.gte')).toBe(
      '2000-01-01',
    );
    expect(lastCall().searchParams.has('primary_release_date.lte')).toBe(false);

    const to = await authedGet('/api/catalog/movies?yearTo=2024');
    expect(to.statusCode).toBe(200);
    expect(lastCall().searchParams.get('primary_release_date.lte')).toBe(
      '2024-12-31',
    );
    expect(lastCall().searchParams.has('primary_release_date.gte')).toBe(false);
  });

  it('accepts an equal from and to year', async () => {
    const res = await authedGet('/api/catalog/movies?yearFrom=1999&yearTo=1999');
    expect(res.statusCode).toBe(200);
    expect(lastCall().searchParams.get('primary_release_date.gte')).toBe(
      '1999-01-01',
    );
    expect(lastCall().searchParams.get('primary_release_date.lte')).toBe(
      '1999-12-31',
    );
  });
});

describe('people search (T2)', () => {
  it('searches TMDB people and maps the typeahead fields', async () => {
    const res = await authedGet('/api/catalog/people?q=song+kang-ho');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      results: [
        {
          id: 17279,
          name: 'Song Kang-ho',
          knownForDepartment: 'Acting',
          profilePath: '/song.jpg',
        },
      ],
    });

    const call = lastCall();
    expect(call.pathname).toBe('/3/search/person');
    expect(call.searchParams.get('query')).toBe('song kang-ho');
    expect(call.searchParams.get('api_key')).toBe(API_KEY);
    expect(call.searchParams.get('include_adult')).toBe('false');
  });

  it.each([
    '/api/catalog/people',
    '/api/catalog/people?q=',
    '/api/catalog/people?q=+++',
  ])('rejects %s without calling TMDB', async (url) => {
    const res = await authedGet(url);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
    expect(calls).toHaveLength(0);
  });
});

describe('TMDB error mapping', () => {
  it.each([
    [401, 502, 'upstream'],
    [404, 502, 'upstream'],
    [500, 502, 'upstream'],
    [429, 503, 'upstream_rate_limited'],
  ])('maps an upstream %i to %i', async (upstream, status, error) => {
    respond = () => ({ status: upstream, body: { status_message: 'nope' } });
    const res = await authedGet('/api/catalog/movie/603');
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ error });
  });

  it('maps a network failure to 502 upstream', async () => {
    respond = () => {
      throw new Error('connection reset');
    };
    const res = await authedGet('/api/catalog/movie/603');
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'upstream' });
  });
});

describe('TMDB response cache', () => {
  it('serves repeated requests from cache until the TTL expires', async () => {
    const first = await authedGet('/api/catalog/genres');
    const second = await authedGet('/api/catalog/genres');
    expect(first.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(calls).toHaveLength(1);

    now += 5 * 60 * 1000 + 1;
    const third = await authedGet('/api/catalog/genres');
    expect(third.statusCode).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it('keys the cache by endpoint and params', async () => {
    await authedGet('/api/catalog/movies?genreId=53');
    await authedGet('/api/catalog/movies?genreId=28');
    expect(calls).toHaveLength(2);
  });
});
