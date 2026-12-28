import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp } from '../src/app.js';
import { createSettings } from '../src/settings.js';
import { createStorage } from '../src/storage.js';
import { createCapabilities } from '../src/capabilities.js';

const ADMIN_PASSWORD = 'secret123';

let tmp: string;
let db: Database.Database;
let app: ReturnType<typeof buildApp>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-settings-'));
  db = new Database(':memory:');
  migrate(db);
  const settings = createSettings(db);
  const capabilities = createCapabilities({
    settings,
    hardwareTranscode: false,
  });
  const storage = createStorage({
    libraryDir: tmp,
    settings,
    minFreeGbDefault: 20,
    statfs: () => ({ bsize: 1024, blocks: 1_000_000, bfree: 900_000 }),
  });
  app = buildApp({
    auth: createAuth(db, ADMIN_PASSWORD),
    db,
    settings,
    storage,
    capabilities,
    defaultProfile: 'auto',
    subtitleLanguages: ['es'],
  });
  await app.ready();
});

afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function cookie(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: ADMIN_PASSWORD },
  });
  const setCookie = res.headers['set-cookie'];
  return Array.isArray(setCookie) ? setCookie[0] : (setCookie as string);
}

describe('GET /api/settings', () => {
  it('requires a session', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(res.statusCode).toBe(401);
  });

  it('returns the env defaults when nothing is stored', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: await cookie() },
    });
    expect(res.json()).toEqual({
      qualityProfile: 'auto',
      subtitleLanguages: ['es'],
      capabilityTier: 'auto',
      minFreeGb: 20,
      uiTheme: 'classic',
    });
  });
});

describe('PUT /api/settings', () => {
  it('stores the overrides and reflects them on the next read', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: await cookie() },
      payload: {
        qualityProfile: 'max',
        subtitleLanguages: ['ko', 'es'],
        capabilityTier: 'gpu',
        minFreeGb: 50,
      },
    });
    expect(put.statusCode).toBe(204);

    const res = await app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: await cookie() },
    });
    expect(res.json()).toEqual({
      qualityProfile: 'max',
      subtitleLanguages: ['ko', 'es'],
      capabilityTier: 'gpu',
      minFreeGb: 50,
      uiTheme: 'classic',
    });
  });

  it('rejects a malformed body', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: await cookie() },
      payload: { qualityProfile: 'nope' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('the UI theme setting (T10, S1)', () => {
  it('returns classic when nothing is stored', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: await cookie() },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().uiTheme).toBe('classic');
  });

  it('stores a valid theme under the ui_theme key', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: await cookie() },
      payload: { uiTheme: 'videoclub' },
    });
    expect(put.statusCode).toBe(204);

    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('ui_theme') as { value: string } | undefined;
    expect(row?.value).toBe('videoclub');
  });

  it('keeps every other setting when only the theme changes', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: await cookie() },
      payload: {
        qualityProfile: 'max',
        subtitleLanguages: ['ko'],
        capabilityTier: 'gpu',
        minFreeGb: 30,
      },
    });

    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: await cookie() },
      payload: { uiTheme: 'videoclub' },
    });
    expect(put.statusCode).toBe(204);

    const res = await app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: await cookie() },
    });
    expect(res.json()).toEqual({
      qualityProfile: 'max',
      subtitleLanguages: ['ko'],
      capabilityTier: 'gpu',
      minFreeGb: 30,
      uiTheme: 'videoclub',
    });
  });

  it('rejects an unknown theme and keeps the stored one', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: await cookie() },
      payload: { uiTheme: 'videoclub' },
    });

    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: await cookie() },
      payload: { uiTheme: 'neon' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });

    const stored = await app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: await cookie() },
    });
    expect(stored.json().uiTheme).toBe('videoclub');
  });

  it('rejects a theme that is not a string', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: await cookie() },
      payload: { uiTheme: 3 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
  });

  it('falls back to classic when the stored value is unknown', async () => {
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run('ui_theme', 'neon', Date.now());

    const res = await app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: await cookie() },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().uiTheme).toBe('classic');
  });
});

describe('GET /api/storage', () => {
  it('reports the volume and the guard state', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/storage',
      headers: { cookie: await cookie() },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totalBytes).toBe(1024 * 1_000_000);
    expect(body.freeBytes).toBe(1024 * 900_000);
    expect(body.minFreeGb).toBe(20);
    expect(body.belowGuard).toBe(true);
  });
});

describe('GET /api/capabilities', () => {
  it('derives a cpu tier without a hardware transcoder', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/capabilities',
      headers: { cookie: await cookie() },
    });
    expect(res.json()).toEqual({
      tier: 'cpu',
      hardwareTranscode: false,
      whisperDevice: 'unknown',
      tierSource: 'auto',
    });
  });

  it('honours a stored tier override', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: await cookie() },
      payload: { capabilityTier: 'gpu' },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/capabilities',
      headers: { cookie: await cookie() },
    });
    expect(res.json()).toEqual({
      tier: 'gpu',
      hardwareTranscode: false,
      whisperDevice: 'unknown',
      tierSource: 'override',
    });
  });
});
