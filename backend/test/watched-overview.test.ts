import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import { createTmdb, type FetchLike } from '../src/tmdb.js';
import { createMovieMeta } from '../src/movie-meta.js';
import type { FastifyInstance } from 'fastify';

const BASE_URL = 'https://tmdb.test/3';
const API_KEY = 'test-key';
const DAY_MS = 24 * 60 * 60 * 1000;

interface FakeResponse {
  status?: number;
  body?: unknown;
}

type Responder = (url: URL) => FakeResponse;

interface DetailFixture {
  id: number;
  title: string;
  releaseDate?: string | null;
  runtime?: number | null;
  genreNames?: string[];
  originCountry?: string[];
  voteAverage?: number;
  posterPath?: string | null;
  directors?: string[];
  cast?: string[];
}

/** A raw TMDB `/movie/{id}` payload (with appended credits). */
function detailRaw(fixture: DetailFixture): unknown {
  return {
    id: fixture.id,
    title: fixture.title,
    release_date: fixture.releaseDate ?? null,
    runtime: fixture.runtime ?? null,
    genres: (fixture.genreNames ?? []).map((name, index) => ({
      id: index + 1,
      name,
    })),
    origin_country: fixture.originCountry ?? [],
    vote_average: fixture.voteAverage ?? 0,
    poster_path: fixture.posterPath ?? null,
    credits: {
      cast: (fixture.cast ?? []).map((name, order) => ({
        id: 1000 + order,
        name,
        character: '',
        profile_path: null,
        order,
      })),
      crew: (fixture.directors ?? []).map((name, index) => ({
        id: 2000 + index,
        name,
        job: 'Director',
        department: 'Directing',
      })),
    },
  };
}

function detailsResponder(details: Record<number, unknown>): Responder {
  return (url) => {
    const match = /^\/3\/movie\/(\d+)$/.exec(url.pathname);
    if (match && Object.hasOwn(details, Number(match[1]))) {
      return { body: details[Number(match[1])] };
    }
    return { status: 404, body: { status_message: 'not found' } };
  };
}

let db: Database.Database;
let app: FastifyInstance;
let calls: URL[];
let respond: Responder;
let now: number;
let inFlight: number;
let maxInFlight: number;
let onFetch: ((url: URL) => Promise<void>) | null;

async function buildTestApp(): Promise<void> {
  db = new Database(':memory:');
  migrate(db);
  calls = [];
  now = 1_000_000_000_000;
  respond = () => ({ status: 404, body: { status_message: 'not found' } });
  inFlight = 0;
  maxInFlight = 0;
  onFetch = null;

  const fetchImpl: FetchLike = async (input) => {
    const url = new URL(input);
    calls.push(url);
    if (onFetch) await onFetch(url);
    const { status = 200, body = {} } = respond(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };

  app = buildApp({
    auth: createAuth(db, 'secret123'),
    db,
    tmdb: createTmdb({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      fetch: fetchImpl,
      // Disable TMDB's in-memory cache so fetch call counts expose only
      // whether the overview used the persistent movie_meta cache.
      cacheTtlMs: 0,
      now: () => now,
    }),
    movieMeta: createMovieMeta(db, { now: () => now }),
  });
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

async function markWatched(tmdbId: number): Promise<void> {
  const token = await loginCookie();
  const res = await app.inject({
    method: 'POST',
    url: '/api/library/watched',
    headers: { cookie: `cinema_session=${token}` },
    payload: { tmdbId },
  });
  expect(res.statusCode).toBe(200);
}

function movieCalls(tmdbId: number): number {
  return calls.filter((call) => call.pathname === `/3/movie/${tmdbId}`).length;
}

beforeEach(async () => {
  await buildTestApp();
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe('GET /api/library/watched/overview', () => {
  it('rejects the overview without a session cookie', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/library/watched/overview',
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'unauthorized' });
    expect(calls).toHaveLength(0);
  });

  it('aggregates KPIs per distinct film and sorts them as the contract says', async () => {
    respond = detailsResponder({
      // Beta runs 100 min, 2020, Spain, rating 7.
      10: detailRaw({
        id: 10,
        title: 'Beta',
        releaseDate: '2020-05-01',
        runtime: 100,
        genreNames: ['Drama', 'Comedy'],
        originCountry: ['ES'],
        voteAverage: 7,
        posterPath: '/beta.jpg',
        directors: ['Zed'],
        cast: ['Ana'],
      }),
      // Alpha repeats Drama inside one film (must count once per film).
      11: detailRaw({
        id: 11,
        title: 'Alpha',
        releaseDate: '2020-01-01',
        runtime: 120,
        genreNames: ['Drama', 'Drama', 'Thriller'],
        originCountry: ['US'],
        voteAverage: 8,
        posterPath: '/alpha.jpg',
        directors: ['Zed', 'Amy'],
        cast: ['Ana', 'Bob'],
      }),
      // Gamma: first origin_country wins, vote 0 → rating null.
      12: detailRaw({
        id: 12,
        title: 'Gamma',
        releaseDate: '1999-03-31',
        runtime: 90,
        genreNames: ['Comedy'],
        originCountry: ['KR', 'US'],
        voteAverage: 0,
        posterPath: null,
        directors: ['Amy'],
        cast: ['Bob', 'Cid'],
      }),
      // Delta: no release year, no runtime, no country, no rating.
      13: detailRaw({
        id: 13,
        title: 'Delta',
        releaseDate: null,
        runtime: null,
        genreNames: ['Drama'],
        originCountry: [],
        voteAverage: 0,
        posterPath: null,
        directors: ['Zed'],
        cast: ['Ana'],
      }),
      14: detailRaw({
        id: 14,
        title: 'Epsilon',
        releaseDate: null,
        runtime: 50,
        genreNames: ['Horror'],
        originCountry: ['FR'],
        voteAverage: 6,
        posterPath: '/eps.jpg',
        directors: ['Nobody', 'Amy'],
        cast: ['Dana'],
      }),
    });

    // Marked in an arbitrary order: the payload sorts films itself.
    for (const tmdbId of [13, 11, 14, 10, 12]) await markWatched(tmdbId);

    const res = await authedGet('/api/library/watched/overview');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      total: 5,
      withMeta: 5,
      minutes: 360,
      genres: [
        { name: 'Drama', count: 3 },
        { name: 'Comedy', count: 2 },
        { name: 'Horror', count: 1 },
        { name: 'Thriller', count: 1 },
      ],
      directors: [
        { name: 'Amy', count: 3 },
        { name: 'Zed', count: 3 },
        { name: 'Nobody', count: 1 },
      ],
      actors: [
        { name: 'Ana', count: 3 },
        { name: 'Bob', count: 2 },
        { name: 'Cid', count: 1 },
        { name: 'Dana', count: 1 },
      ],
      films: [
        {
          tmdbId: 11,
          title: 'Alpha',
          releaseDate: '2020-01-01',
          year: 2020,
          runtime: 120,
          genres: ['Drama', 'Thriller'],
          country: 'US',
          rating: 8,
          posterPath: '/alpha.jpg',
          directors: ['Zed', 'Amy'],
          cast: ['Ana', 'Bob'],
        },
        {
          tmdbId: 10,
          title: 'Beta',
          releaseDate: '2020-05-01',
          year: 2020,
          runtime: 100,
          genres: ['Drama', 'Comedy'],
          country: 'ES',
          rating: 7,
          posterPath: '/beta.jpg',
          directors: ['Zed'],
          cast: ['Ana'],
        },
        {
          tmdbId: 12,
          title: 'Gamma',
          releaseDate: '1999-03-31',
          year: 1999,
          runtime: 90,
          genres: ['Comedy'],
          country: 'KR',
          rating: null,
          posterPath: null,
          directors: ['Amy'],
          cast: ['Bob', 'Cid'],
        },
        {
          tmdbId: 13,
          title: 'Delta',
          releaseDate: null,
          year: null,
          runtime: null,
          genres: ['Drama'],
          country: null,
          rating: null,
          posterPath: null,
          directors: ['Zed'],
          cast: ['Ana'],
        },
        {
          tmdbId: 14,
          title: 'Epsilon',
          releaseDate: null,
          year: null,
          runtime: 50,
          genres: ['Horror'],
          country: 'FR',
          rating: 6,
          posterPath: '/eps.jpg',
          directors: ['Nobody', 'Amy'],
          cast: ['Dana'],
        },
      ],
    });
  });

  it('reuses a fresh persistent cache entry without calling TMDB again', async () => {
    respond = detailsResponder({
      20: detailRaw({
        id: 20,
        title: 'Cached',
        releaseDate: '2001-01-01',
        runtime: 100,
        genreNames: ['Drama'],
        voteAverage: 7,
        directors: ['One'],
        cast: ['Actor'],
      }),
    });
    await markWatched(20);

    const first = await authedGet('/api/library/watched/overview');
    expect(first.statusCode).toBe(200);
    expect(first.json().withMeta).toBe(1);
    expect(movieCalls(20)).toBe(1);

    // Well past TMDB's own cache, still inside the 30-day persistent TTL.
    now += 29 * DAY_MS;
    const second = await authedGet('/api/library/watched/overview');
    expect(second.statusCode).toBe(200);
    expect(second.json().films).toEqual(first.json().films);
    expect(movieCalls(20)).toBe(1);

    // At 30 days the row is stale and gets refreshed from TMDB.
    now += DAY_MS;
    respond = detailsResponder({
      20: detailRaw({
        id: 20,
        title: 'Refreshed',
        releaseDate: '2001-01-01',
        runtime: 110,
        genreNames: ['Drama'],
        voteAverage: 7,
        directors: ['One'],
        cast: ['Actor'],
      }),
    });
    const third = await authedGet('/api/library/watched/overview');
    expect(third.statusCode).toBe(200);
    expect(third.json().films[0].title).toBe('Refreshed');
    expect(third.json().minutes).toBe(110);
    expect(movieCalls(20)).toBe(2);
  });

  it('refreshes rows cached before the release date existed', async () => {
    respond = detailsResponder({
      20: detailRaw({ id: 20, title: 'Old row', releaseDate: '2001-07-15' }),
    });
    await markWatched(20);
    await authedGet('/api/library/watched/overview');

    // Rebuild the version 20 database: a fresh row without the column.
    db.exec('ALTER TABLE movie_meta DROP COLUMN release_date');
    db.exec('DELETE FROM schema_migrations WHERE version = 21');
    migrate(db);
    calls = [];

    const res = await authedGet('/api/library/watched/overview');
    expect(movieCalls(20)).toBe(1);
    expect(res.json().films).toMatchObject([
      { tmdbId: 20, releaseDate: '2001-07-15', year: 2001 },
    ]);
  });

  it('falls back to the stale cached row when TMDB fails', async () => {
    respond = detailsResponder({
      20: detailRaw({
        id: 20,
        title: 'Stale',
        releaseDate: '2001-01-01',
        runtime: 100,
        genreNames: ['Drama'],
        voteAverage: 7,
        directors: ['One'],
        cast: ['Actor'],
      }),
    });
    await markWatched(20);
    expect((await authedGet('/api/library/watched/overview')).statusCode).toBe(200);
    expect(movieCalls(20)).toBe(1);

    now += 31 * DAY_MS;
    respond = () => ({ status: 500, body: { status_message: 'boom' } });

    const res = await authedGet('/api/library/watched/overview');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      total: 1,
      withMeta: 1,
      minutes: 100,
      films: [{ tmdbId: 20, title: 'Stale', runtime: 100 }],
    });
    expect(movieCalls(20)).toBe(2);
  });

  it('omits a film with no cache when TMDB fails and still returns 200', async () => {
    respond = (url) => {
      if (url.pathname === '/3/movie/30') {
        return {
          body: detailRaw({
            id: 30,
            title: 'Known',
            releaseDate: '2010-01-01',
            runtime: 100,
            genreNames: ['Drama'],
            voteAverage: 7,
            directors: ['One'],
            cast: ['Actor'],
          }),
        };
      }
      return { status: 500, body: { status_message: 'boom' } };
    };
    await markWatched(30);
    await markWatched(40);

    const res = await authedGet('/api/library/watched/overview');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      total: 2,
      withMeta: 1,
      minutes: 100,
      genres: [{ name: 'Drama', count: 1 }],
      directors: [{ name: 'One', count: 1 }],
      actors: [{ name: 'Actor', count: 1 }],
      films: [
        {
          tmdbId: 30,
          title: 'Known',
          releaseDate: '2010-01-01',
          year: 2010,
          runtime: 100,
          genres: ['Drama'],
          country: null,
          rating: 7,
          posterPath: null,
          directors: ['One'],
          cast: ['Actor'],
        },
      ],
    });
  });

  it('caps billed cast at MAIN_CAST_LIMIT per film', async () => {
    const cast = Array.from({ length: 12 }, (_unused, index) => `Actor ${index}`);
    respond = detailsResponder({
      50: detailRaw({
        id: 50,
        title: 'Many Cast',
        releaseDate: '2015-01-01',
        runtime: 80,
        genreNames: ['Drama'],
        voteAverage: 6,
        directors: ['One'],
        cast,
      }),
    });
    await markWatched(50);

    const res = await authedGet('/api/library/watched/overview');
    expect(res.statusCode).toBe(200);
    expect(res.json().films[0].cast).toEqual(cast.slice(0, 10));
    expect(res.json().actors).toEqual(
      cast.slice(0, 10).map((name) => ({ name, count: 1 })),
    );
  });

  it('fetches missing metadata with at most 4 concurrent TMDB calls', async () => {
    const ids = Array.from({ length: 10 }, (_unused, index) => 100 + index);
    const details: Record<number, unknown> = {};
    for (const id of ids) {
      details[id] = detailRaw({
        id,
        title: `Film ${id}`,
        releaseDate: '2000-01-01',
        runtime: 10,
        genreNames: ['Drama'],
        directors: ['One'],
        cast: ['Actor'],
      });
    }
    respond = detailsResponder(details);
    for (const id of ids) await markWatched(id);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let resolveFour!: () => void;
    const fourStarted = new Promise<void>((resolve) => {
      resolveFour = resolve;
    });
    onFetch = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (inFlight === 4) resolveFour();
      await gate;
      inFlight -= 1;
    };

    const pending = authedGet('/api/library/watched/overview');
    await fourStarted;
    // Give an unbounded implementation time to start every remaining fetch.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(inFlight).toBe(4);
    release();

    const res = await pending;
    expect(res.statusCode).toBe(200);
    expect(res.json().films).toHaveLength(10);
    expect(maxInFlight).toBe(4);
  });
});
