/**
 * T14: the worker's GPU-yield probe — `POST /api/internal/playback/transcode-active`.
 *
 * The endpoint is registered only when a Jellyfin client is wired (the playback
 * stack), and answers with the token-gated `{transcodeActive}` the worker reads
 * before and during GPU transcription. It is fail-open: any Jellyfin error is
 * reported as "not transcoding" so subtitle generation is never starved.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { buildApp } from '../src/app.js';
import { createLibrary } from '../src/library.js';
import {
  createJellyfin,
  type Jellyfin,
  type JellyfinFetch,
} from '../src/jellyfin.js';

const TOKEN = 'worker-secret-token';
const ADMIN_PASSWORD = 'secret123';

let tmp: string;
let db: Database.Database;
let app: ReturnType<typeof buildApp>;

function jellyfinWith(body: unknown, status = 200): Jellyfin {
  const fetch: JellyfinFetch = async () =>
    new Response(body === undefined ? null : JSON.stringify(body), { status });
  return createJellyfin({
    baseUrl: 'http://jellyfin.test:8096',
    apiKey: 'k',
    fetch,
  });
}

function build(jellyfin: Jellyfin): void {
  db = new Database(':memory:');
  migrate(db);
  createLibrary(db);
  const libraryDir = path.join(tmp, 'library');
  fs.mkdirSync(libraryDir, { recursive: true });
  app = buildApp({
    auth: createAuth(db, ADMIN_PASSWORD),
    db,
    jellyfin,
    workerToken: TOKEN,
    libraryDir,
    subtitleLanguages: ['es'],
  });
}

function probe(headers: Record<string, string> = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/internal/playback/transcode-active',
    headers,
  });
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-transcode-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('POST /api/internal/playback/transcode-active', () => {
  it('reports true while a session is transcoding', async () => {
    build(
      jellyfinWith([
        {
          Id: 'a',
          PlayState: { PlayMethod: 'Transcode' },
          TranscodingInfo: { TranscodeReasons: ['VideoCodecNotSupported'] },
        },
      ]),
    );
    await app.ready();

    const res = await probe({ authorization: `Bearer ${TOKEN}` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ transcodeActive: true });
  });

  it('reports false for direct play', async () => {
    build(jellyfinWith([{ Id: 'a', PlayState: { PlayMethod: 'DirectPlay' } }]));
    await app.ready();

    const res = await probe({ authorization: `Bearer ${TOKEN}` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ transcodeActive: false });
  });

  it('fails open (false) when Jellyfin errors', async () => {
    build(jellyfinWith(null, 500));
    await app.ready();

    const res = await probe({ authorization: `Bearer ${TOKEN}` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ transcodeActive: false });
  });

  it('requires the worker token', async () => {
    build(jellyfinWith([]));
    await app.ready();

    const res = await probe({});

    expect(res.statusCode).toBe(401);
  });

  // T14 regression: Jellyfin signals a transcode at the SESSION level
  // (`TranscodingInfo`) and via `PlayState.PlayMethod`; it does NOT nest the
  // info under `PlayState.TranscodeInfo`.
  it('reports true for a real session with top-level TranscodingInfo', async () => {
    build(
      jellyfinWith([
        {
          Id: 'a',
          PlayState: { PlayMethod: 'Transcode', MediaSourceId: 'ms1' },
          TranscodingInfo: {
            VideoCodec: 'h264',
            IsVideoDirect: false,
            TranscodeReasons: ['VideoCodecNotSupported'],
          },
        },
      ]),
    );
    await app.ready();

    const res = await probe({ authorization: `Bearer ${TOKEN}` });

    expect(res.json()).toEqual({ transcodeActive: true });
  });

  it('reports true for PlayState.PlayMethod = Transcode alone', async () => {
    build(jellyfinWith([{ Id: 'a', PlayState: { PlayMethod: 'Transcode' } }]));
    await app.ready();

    const res = await probe({ authorization: `Bearer ${TOKEN}` });

    expect(res.json()).toEqual({ transcodeActive: true });
  });

  it('reports false for direct play / direct stream', async () => {
    build(
      jellyfinWith([
        { Id: 'a', PlayState: { PlayMethod: 'DirectPlay' }, TranscodingInfo: null },
        {
          Id: 'b',
          PlayState: { PlayMethod: 'DirectStream' },
          TranscodingInfo: { TranscodeReasons: [] },
        },
      ]),
    );
    await app.ready();

    const res = await probe({ authorization: `Bearer ${TOKEN}` });

    expect(res.json()).toEqual({ transcodeActive: false });
  });
});
