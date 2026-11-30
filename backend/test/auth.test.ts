import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp, parseCookies } from '../src/app.js';
import type { FastifyInstance } from 'fastify';

let db: Database.Database;
let app: FastifyInstance;

beforeAll(async () => {
  db = new Database(':memory:');
  migrate(db);
  app = buildApp({ auth: createAuth(db, 'secret123') });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  db.close();
});

function sessionCookie(res: { headers: Record<string, unknown> }): string {
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie.join('; ') : String(setCookie ?? '');
  const cookies = parseCookies(raw);
  return cookies.cinema_session;
}

describe('auth', () => {
  it('rejects a wrong password', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'nope' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'invalid_password' });
  });

  it('rejects a missing password', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {},
    });
    expect(res.statusCode).toBe(401);
  });

  it('logs in with the correct password and sets a session cookie', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'secret123' },
    });
    expect(res.statusCode).toBe(200);
    expect(sessionCookie(res)).toBeTruthy();
  });

  it('reports unauthenticated before login', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.json()).toEqual({ authenticated: false });
  });

  it('reports authenticated with a valid cookie, then logs out', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'secret123' },
    });
    const token = sessionCookie(login);

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `cinema_session=${token}` },
    });
    expect(me.json()).toEqual({ authenticated: true });

    await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: `cinema_session=${token}` },
    });

    const after = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `cinema_session=${token}` },
    });
    expect(after.json()).toEqual({ authenticated: false });
  });
});

describe('parseCookies', () => {
  it('parses a cookie header', () => {
    expect(
      parseCookies('cinema_session=abc; Path=/; HttpOnly'),
    ).toMatchObject({ cinema_session: 'abc' });
  });
  it('returns empty for undefined', () => {
    expect(parseCookies(undefined)).toEqual({});
  });
});
