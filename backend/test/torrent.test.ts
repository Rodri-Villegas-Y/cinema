import { describe, it, expect } from 'vitest';
import {
  QbtError,
  createTorrentClient,
  type TorrentFetch,
} from '../src/torrent.js';

const BASE = 'https://qbt.test';

interface Call {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Handler = (call: Call, index: number) => Response | Promise<Response>;

function response(body: string, init: ResponseInit = {}): Response {
  return new Response(body, init);
}

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

function loginOk(sid = 'sess-1'): Response {
  return response('Ok.', {
    status: 200,
    headers: { 'set-cookie': `SID=${sid}; HttpOnly; Path=/` },
  });
}

function loginOkV5(sid = 'v5-sess-1'): Response {
  // 204 must have a null body.
  return new Response(null, {
    status: 204,
    headers: { 'set-cookie': `QBT_SID_8080=${sid}; HttpOnly; Path=/` },
  });
}

function asForm(body: unknown): URLSearchParams {
  return body instanceof URLSearchParams
    ? body
    : new URLSearchParams(String(body ?? ''));
}

function asMultipart(body: unknown): FormData {
  if (!(body instanceof FormData)) {
    throw new Error(`expected FormData, got ${typeof body}`);
  }
  return body;
}

function createFetch(handler: Handler) {
  const calls: Call[] = [];
  const fetchImpl: TorrentFetch = async (input, init) => {
    const call: Call = {
      url: new URL(input),
      method: init?.method ?? 'GET',
      headers: { ...((init?.headers ?? {}) as Record<string, string>) },
      body: init?.body,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { calls, fetchImpl };
}

function client(fetchImpl: TorrentFetch) {
  return createTorrentClient({
    baseUrl: BASE,
    username: 'admin',
    password: 'secret',
    fetch: fetchImpl,
  });
}

const RAW_INFO = [
  {
    hash: 'aaa111',
    name: 'Movie.2024.1080p',
    state: 'downloading',
    progress: 0.42,
    size: 4 * 1024 ** 3,
    completed: 1610612736,
    amount_left: 2684354560,
    save_path: '/data/torrents',
    content_path: '/data/torrents/Movie.2024.1080p',
    category: 'movies',
    ratio: 0.1,
    seeding_time: 3600,
    eta: 120,
  },
];

describe('qBittorrent client auth', () => {
  it('logs in once and reuses the SID cookie', async () => {
    const { calls, fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      return json(RAW_INFO);
    });
    const torrent = client(fetchImpl);

    await torrent.info();
    await torrent.info();

    const logins = calls.filter((c) => c.url.pathname === '/api/v2/auth/login');
    expect(logins).toHaveLength(1);
    const login = asForm(logins[0].body);
    expect(login.get('username')).toBe('admin');
    expect(login.get('password')).toBe('secret');

    const infoCalls = calls.filter(
      (c) => c.url.pathname === '/api/v2/torrents/info',
    );
    expect(infoCalls).toHaveLength(2);
    expect(infoCalls[0].headers.cookie).toBe('SID=sess-1');
  });

  it('accepts qBittorrent 5.x login (204 + QBT_SID_<port> cookie)', async () => {
    const { calls, fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOkV5();
      return json([], { status: 200 });
    });
    const c = client(fetchImpl);
    await c.info();

    const infoCalls = calls.filter(
      (call) => call.url.pathname === '/api/v2/torrents/info',
    );
    expect(infoCalls).toHaveLength(1);
    expect(infoCalls[0].headers.cookie).toBe('QBT_SID_8080=v5-sess-1');
  });

  it('re-logs in and retries once after a 403', async () => {
    let logins = 0;
    let infoCalls = 0;
    const { calls, fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') {
        logins += 1;
        return loginOk(`sess-${logins}`);
      }
      infoCalls += 1;
      if (infoCalls === 1) return response('Forbidden', { status: 403 });
      return json(RAW_INFO);
    });
    const torrent = client(fetchImpl);

    const infos = await torrent.info();

    expect(infos).toHaveLength(1);
    expect(logins).toBe(2);
    expect(calls.at(-1)?.headers.cookie).toBe('SID=sess-2');
  });

  it('throws a QbtError when the login answer is not Ok.', async () => {
    const { fetchImpl } = createFetch(() =>
      response('Fails.', { status: 200 }),
    );
    const torrent = client(fetchImpl);

    await expect(torrent.info()).rejects.toBeInstanceOf(QbtError);
  });

  it('wraps a non-2xx answer as a typed QbtError', async () => {
    const { fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      return response('boom', { status: 500 });
    });
    const torrent = client(fetchImpl);

    const error = await torrent.info().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(QbtError);
    expect((error as QbtError).status).toBe(500);
    expect((error as QbtError).name).toBe('QbtError');
  });
});

describe('qBittorrent client torrents', () => {
  it('adds a magnet paused with save path and category', async () => {
    const infoHash = 'a'.repeat(40);
    const magnet = `magnet:?xt=urn:btih:${infoHash}&dn=Movie.2024.1080p`;
    const { calls, fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      if (call.url.pathname === '/api/v2/torrents/add') {
        return response('Ok.', { status: 200 });
      }
      return json([]);
    });
    const torrent = client(fetchImpl);

    const hash = await torrent.addTorrent({
      source: magnet,
      paused: true,
      savePath: '/data/torrents',
      category: 'movies',
    });

    expect(hash).toBe(infoHash);
    const add = calls.find((c) => c.url.pathname === '/api/v2/torrents/add');
    expect(add?.method).toBe('POST');
    const form = asMultipart(add?.body);
    expect(form.get('urls')).toBe(magnet);
    expect(form.get('paused')).toBe('true');
    expect(form.get('savepath')).toBe('/data/torrents');
    expect(form.get('category')).toBe('movies');
    // A magnet never needs the pre-add listing.
    expect(
      calls.filter((c) => c.url.pathname === '/api/v2/torrents/info'),
    ).toHaveLength(0);
  });

  it('returns an explicit info hash without an extra lookup', async () => {
    const { calls, fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      return response('Ok.', { status: 200 });
    });
    const torrent = client(fetchImpl);

    const hash = await torrent.addTorrent({
      source: 'https://indexer.test/dl/1.torrent',
      infoHash: 'bbb222',
    });

    expect(hash).toBe('bbb222');
    expect(
      calls.filter((c) => c.url.pathname === '/api/v2/torrents/info'),
    ).toHaveLength(0);
  });

  it('finds the new hash by diffing the list for a .torrent URL', async () => {
    let added = false;
    const { fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      if (call.url.pathname === '/api/v2/torrents/add') {
        added = true;
        return response('Ok.', { status: 200 });
      }
      return json(
        added
          ? [{ ...RAW_INFO[0], hash: 'ccc333' }]
          : [{ ...RAW_INFO[0], hash: 'old999' }],
      );
    });
    const torrent = client(fetchImpl);

    const hash = await torrent.addTorrent({
      source: 'https://indexer.test/dl/1.torrent',
    });
    expect(hash).toBe('ccc333');
  });

  it('treats a 409 on add as already present and returns the known hash', async () => {
    // qBittorrent 5.x answers 409 when the same hash is already in the
    // session (a stalled torrent we tried to re-add). That is not an error:
    // the torrent is there, so the orchestrator can keep driving it.
    const infoHash = 'd'.repeat(40);
    const { calls, fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      if (call.url.pathname === '/api/v2/torrents/add') {
        return response('Conflict', { status: 409 });
      }
      return response('', { status: 200 });
    });
    const torrent = client(fetchImpl);

    const hash = await torrent.addTorrent({
      source: `magnet:?xt=urn:btih:${infoHash}`,
      infoHash,
      savePath: '/data/torrents',
      category: 'movies',
    });

    expect(hash).toBe(infoHash);
    const start = calls.find(
      (c) => c.url.pathname === '/api/v2/torrents/start',
    );
    expect(asForm(start?.body).get('hashes')).toBe(infoHash);
  });

  it('still throws a 409 when the hash cannot be determined', async () => {
    const { fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      if (call.url.pathname === '/api/v2/torrents/add') {
        return response('Conflict', { status: 409 });
      }
      return json([]);
    });
    const torrent = client(fetchImpl);

    const error = await torrent
      .addTorrent({ source: 'https://indexer.test/dl/1.torrent' })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(QbtError);
    expect((error as QbtError).status).toBe(409);
  });

  it('maps torrents/info to the fields the orchestrator needs', async () => {
    const { calls, fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      return json(RAW_INFO);
    });
    const torrent = client(fetchImpl);

    const infos = await torrent.info(['aaa111', 'bbb222']);

    expect(infos).toEqual([
      {
        hash: 'aaa111',
        name: 'Movie.2024.1080p',
        state: 'downloading',
        progress: 0.42,
        size: 4 * 1024 ** 3,
        completed: 1610612736,
        amount_left: 2684354560,
        eta: 120,
        save_path: '/data/torrents',
        content_path: '/data/torrents/Movie.2024.1080p',
        category: 'movies',
        ratio: 0.1,
        seeding_time: 3600,
      },
    ]);
    const info = calls.find((c) => c.url.pathname === '/api/v2/torrents/info');
    expect(info?.url.searchParams.get('hashes')).toBe('aaa111|bbb222');
  });

  it('defaults a missing or malformed ratio/seeding_time to 0', async () => {
    // The retention sweep (T15a) divides seeding_time by 3600 and compares
    // the ratio, so a non-numeric answer must never become NaN.
    const { fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      return json([
        {
          ...RAW_INFO[0],
          hash: 'aaa111',
          ratio: 'oops',
          seeding_time: null,
        },
        { ...RAW_INFO[0], hash: 'bbb222', ratio: null, seeding_time: -3 },
      ]);
    });
    const torrent = client(fetchImpl);

    const infos = await torrent.info();

    expect(infos.map((info) => info.ratio)).toEqual([0, 0]);
    // A present (even negative) number is passed through untouched.
    expect(infos.map((info) => info.seeding_time)).toEqual([0, -3]);
  });

  it('maps torrents/files and sends the hash', async () => {
    const { calls, fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      return json([
        { name: 'Movie.2024.mkv', size: 4 * 1024 ** 3, priority: 1 },
        { name: 'setup.exe', size: 1024, priority: 1 },
      ]);
    });
    const torrent = client(fetchImpl);

    const files = await torrent.files('aaa111');

    expect(files).toEqual([
      { name: 'Movie.2024.mkv', size: 4 * 1024 ** 3 },
      { name: 'setup.exe', size: 1024 },
    ]);
    const call = calls.find((c) => c.url.pathname === '/api/v2/torrents/files');
    expect(call?.url.searchParams.get('hash')).toBe('aaa111');
  });

  it('rejects a list answer that is not a list', async () => {
    const { fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      return json({ error: 'nope' });
    });
    const torrent = client(fetchImpl);

    await expect(torrent.info()).rejects.toBeInstanceOf(QbtError);
    await expect(torrent.files('aaa111')).rejects.toBeInstanceOf(QbtError);
  });

  it('starts, stops and deletes torrents with form bodies', async () => {
    const { calls, fetchImpl } = createFetch((call) => {
      if (call.url.pathname === '/api/v2/auth/login') return loginOk();
      return response('', { status: 200 });
    });
    const torrent = client(fetchImpl);

    await torrent.start(['aaa111', 'bbb222']);
    await torrent.stop('aaa111');
    await torrent.delete('aaa111', true);
    await torrent.forceStart('aaa111', true);
    await torrent.forceStart(['aaa111', 'bbb222'], false);

    const forced = calls.filter(
      (c) => c.url.pathname === '/api/v2/torrents/setForceStart',
    );
    expect(forced).toHaveLength(2);
    expect(asForm(forced[0].body).get('value')).toBe('true');
    expect(asForm(forced[1].body).get('hashes')).toBe('aaa111|bbb222');
    expect(asForm(forced[1].body).get('value')).toBe('false');

    const start = calls.find(
      (c) => c.url.pathname === '/api/v2/torrents/start',
    );
    expect(start?.method).toBe('POST');
    expect(asForm(start?.body).get('hashes')).toBe('aaa111|bbb222');

    const stop = calls.find((c) => c.url.pathname === '/api/v2/torrents/stop');
    expect(asForm(stop?.body).get('hashes')).toBe('aaa111');

    const del = calls.find((c) => c.url.pathname === '/api/v2/torrents/delete');
    const deleteForm = asForm(del?.body);
    expect(deleteForm.get('hashes')).toBe('aaa111');
    expect(deleteForm.get('deleteFiles')).toBe('true');
  });
});
