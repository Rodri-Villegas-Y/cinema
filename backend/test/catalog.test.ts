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

const MATRIX_DETAIL_RAW = {
  ...MATRIX_RAW,
  imdb_id: 'tt0133093',
  genres: [
    { id: 28, name: 'Action' },
    { id: 878, name: 'Science Fiction' },
  ],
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
    });
    expect(lastCall().pathname).toBe('/3/movie/603');
  });

  it('rejects a non-numeric movie id', async () => {
    const res = await authedGet('/api/catalog/movie/abc');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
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
