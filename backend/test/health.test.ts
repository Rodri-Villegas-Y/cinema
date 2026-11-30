import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp } from '../src/app.js';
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

describe('health', () => {
  it('returns ok without auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok' });
  });
});
