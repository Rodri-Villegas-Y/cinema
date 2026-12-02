import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp } from '../src/app.js';

const INDEX_MARKER = '<title>cinema-test-index</title>';
const INDEX_HTML =
  `<!doctype html><html><head>${INDEX_MARKER}</head>` +
  '<body><div id="root"></div></body></html>';

let db: Database.Database;
let app: FastifyInstance;
let emptyApp: FastifyInstance;
let distDir: string;
let missingDir: string;

beforeAll(async () => {
  distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-web-dist-'));
  missingDir = path.join(distDir, 'does-not-exist');
  fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), INDEX_HTML);
  fs.writeFileSync(
    path.join(distDir, 'assets', 'app-abc123.js'),
    'console.log("cinema");\n',
  );

  db = new Database(':memory:');
  migrate(db);
  app = buildApp({ auth: createAuth(db, 'secret123'), webDistDir: distDir });
  emptyApp = buildApp({
    auth: createAuth(db, 'secret123'),
    webDistDir: missingDir,
  });
  await app.ready();
  await emptyApp.ready();
});

afterAll(async () => {
  await app.close();
  await emptyApp.close();
  db.close();
  fs.rmSync(distDir, { recursive: true, force: true });
});

describe('static web app', () => {
  it('serves the built index.html at /', async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain(INDEX_MARKER);
  });

  it('serves built assets from their real paths', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/assets/app-abc123.js',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('console.log("cinema")');
  });

  it('never caches the HTML shell but caches hashed assets forever', async () => {
    const index = await app.inject({ method: 'GET', url: '/' });
    expect(index.headers['cache-control']).toBe('no-store');

    const asset = await app.inject({
      method: 'GET',
      url: '/assets/app-abc123.js',
    });
    expect(asset.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );

    // The history fallback (e.g. /movie/603) is the same HTML shell.
    const route = await app.inject({ method: 'GET', url: '/movie/603' });
    expect(route.headers['cache-control']).toBe('no-store');
  });

  it('falls back to index.html for client-side routes', async () => {
    for (const url of ['/browse', '/movie/123', '/library/deep/link']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['content-type'], url).toContain('text/html');
      expect(res.body, url).toContain(INDEX_MARKER);
    }
  });

  it('does not swallow /api/health with the SPA fallback', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.json()).toMatchObject({ status: 'ok' });
  });

  it('does not swallow auth routes with the SPA fallback', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'nope' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'invalid_password' });
  });

  it('answers unknown /api/* paths with a JSON 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('answers unknown /ws* paths with a JSON 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/ws/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('keeps the API usable when the build output is missing', async () => {
    const health = await emptyApp.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    const root = await emptyApp.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(404);
    const spaRoute = await emptyApp.inject({
      method: 'GET',
      url: '/browse',
    });
    expect(spaRoute.statusCode).toBe(404);
  });
});
