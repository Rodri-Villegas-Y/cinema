/**
 * qBittorrent WebUI API v2 client.
 *
 * Only the calls the download orchestrator needs. The WebUI authenticates by
 * setting a `SID` cookie after a form login; this client keeps that session
 * and logs in again once if the server answers 403 (session expired/restart).
 *
 * `fetch` is injectable so tests never need a live qBittorrent.
 */

export interface QbtTorrentInfo {
  hash: string;
  name: string;
  /** qBittorrent state, e.g. `metaDL`, `downloading`, `stalledDL`. */
  state: string;
  /** 0..1. */
  progress: number;
  /** Total size of the torrent, in bytes. */
  size: number;
  /** Bytes already downloaded (qBittorrent's `completed`). */
  completed: number;
  /** Bytes still to download (qBittorrent's `amount_left`). */
  amount_left: number;
  /**
   * Estimated seconds left. qBittorrent answers `8640000` for "infinite"
   * (no peers, no estimate), so callers treat that as unknown (S2).
   */
  eta: number;
  save_path: string;
  content_path: string;
  category: string;
  /** uploaded/downloaded (T15a retention). */
  ratio: number;
  /** Seconds this torrent has been seeding (T15a retention). */
  seeding_time: number;
}

export interface QbtTorrentFile {
  name: string;
  size: number;
}

export interface AddTorrentInput {
  /** Magnet URI or HTTP(S) URL to a `.torrent` file (sent as `urls`). */
  source?: string;
  /** Torrent file bytes (sent as `torrents` instead of `urls`). */
  file?: { name: string; data: Uint8Array };
  /**
   * Release info hash when known. Returned directly and used to skip the
   * post-add lookup qBittorrent does not always make possible.
   */
  infoHash?: string;
  paused?: boolean;
  savePath?: string;
  category?: string;
}

export type TorrentFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export interface TorrentOptions {
  baseUrl: string;
  username: string;
  password?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: TorrentFetch;
}

/** Upstream failure; `status` is qBittorrent's HTTP status (0 = local). */
export class QbtError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'QbtError';
    this.status = status;
  }
}

export interface TorrentClient {
  login(): Promise<void>;
  addTorrent(input: AddTorrentInput): Promise<string>;
  info(hashes?: string | string[]): Promise<QbtTorrentInfo[]>;
  files(hash: string): Promise<QbtTorrentFile[]>;
  start(hashes: string | string[]): Promise<void>;
  stop(hashes: string | string[]): Promise<void>;
  /**
   * Force-start (or release) torrents, bypassing qBittorrent's queue. A magnet
   * waiting in `queuedDL` never fetches its metadata, so the download
   * orchestrator forces it while it waits for the file list (T18).
   */
  forceStart(hashes: string | string[], value?: boolean): Promise<void>;
  delete(hashes: string | string[], deleteFiles?: boolean): Promise<void>;
}

const BTIH = /urn:btih:([0-9a-z]{32,40})/i;

function hashFromMagnet(source: string | undefined): string | null {
  if (!source || !source.startsWith('magnet:')) return null;
  const match = BTIH.exec(source);
  return match ? match[1].toLowerCase() : null;
}

interface SessionCookie {
  name: string;
  value: string;
}

function parseSessionCookie(res: Response): SessionCookie | null {
  const header = res.headers.get('set-cookie');
  if (!header) return null;
  // qBittorrent 5.x sets `QBT_SID_<port>=...`; 4.x set `SID=...`. Capture
  // whatever name the server uses.
  const match = /^\s*([^=;\s]+)=([^;]*)/.exec(header);
  return match ? { name: match[1], value: match[2] } : null;
}

function joinHashes(hashes: string | string[]): string {
  return Array.isArray(hashes) ? hashes.join('|') : hashes;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function createTorrentClient(options: TorrentOptions): TorrentClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const username = options.username;
  const password = options.password ?? '';
  const doFetch: TorrentFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));

  let sessionCookie: SessionCookie | null = null;
  let loggedIn = false;

  async function login(): Promise<void> {
    const res = await doFetch(`${baseUrl}/api/v2/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        referer: baseUrl,
      },
      body: new URLSearchParams({ username, password }),
    });
    const body = (await res.text()).trim();
    // qBittorrent 4.x replies 200 "Ok."; 5.x replies 204 No Content.
    const ok = res.status === 204 || (res.status === 200 && body === 'Ok.');
    if (!ok) {
      throw new QbtError(
        `qBittorrent login failed (${res.status})`,
        res.status,
      );
    }
    sessionCookie = parseSessionCookie(res);
    loggedIn = true;
  }

  function requestInit(init: RequestInit | undefined): RequestInit {
    const headers: Record<string, string> = {
      ...((init?.headers ?? {}) as Record<string, string>),
    };
    headers.referer = baseUrl;
    if (sessionCookie) {
      headers.cookie = `${sessionCookie.name}=${sessionCookie.value}`;
    }
    return { ...init, headers };
  }

  async function request(path: string, init?: RequestInit): Promise<Response> {
    if (!loggedIn) await login();
    let res = await doFetch(`${baseUrl}${path}`, requestInit(init));
    if (res.status === 403) {
      // Session expired or qBittorrent restarted: log in once and retry.
      loggedIn = false;
      sessionCookie = null;
      await login();
      res = await doFetch(`${baseUrl}${path}`, requestInit(init));
    }
    if (!res.ok) {
      throw new QbtError(`qBittorrent ${res.status} for ${path}`, res.status);
    }
    return res;
  }

  /**
   * A list endpoint's answer. Anything else is a failure, never "nothing":
   * the orphan cleanup deletes what no torrent uses.
   */
  async function listBody(res: Response): Promise<Record<string, unknown>[]> {
    const body = (await res.json()) as unknown;
    if (!Array.isArray(body)) {
      throw new QbtError('qBittorrent did not answer with a list', 0);
    }
    return body as Record<string, unknown>[];
  }

  async function addTorrent(input: AddTorrentInput): Promise<string> {
    if (!input.source && !input.file) {
      throw new QbtError('addTorrent needs a source or a file', 0);
    }
    const explicit =
      (input.infoHash ?? hashFromMagnet(input.source))?.toLowerCase() ?? null;

    // qBittorrent's add endpoint does not return the hash. When the caller
    // cannot provide it (a plain .torrent URL), diff the list around the add.
    let known: Set<string> | null = null;
    if (!explicit) {
      const before = await client.info();
      known = new Set(before.map((torrent) => torrent.hash.toLowerCase()));
    }

    const form = new FormData();
    if (input.source) form.set('urls', input.source);
    if (input.file) {
      form.set(
        'torrents',
        new Blob([new Uint8Array(input.file.data)]),
        input.file.name,
      );
    }
    form.set('paused', input.paused ? 'true' : 'false');
    if (input.savePath) form.set('savepath', input.savePath);
    if (input.category) form.set('category', input.category);

    const res = await request('/api/v2/torrents/add', {
      method: 'POST',
      body: form,
    }).catch(async (error: unknown) => {
      // qBittorrent 5.x answers 409 when the hash is already in the session
      // (a torrent we tried before, e.g. after a stall). The payload exists,
      // so report it as added and make sure it is running: the caller drives
      // it through the normal metadata → safety → start flow.
      if (error instanceof QbtError && error.status === 409 && explicit) {
        await client.start(explicit);
        return null;
      }
      throw error;
    });
    if (res === null) return explicit as string;
    const body = (await res.text()).trim();

    if (explicit) return explicit;
    const fromBody = /^[0-9a-f]{40}$/i.test(body) ? body.toLowerCase() : null;
    if (fromBody) return fromBody;

    const after = await client.info();
    const added = after.find(
      (torrent) => !known?.has(torrent.hash.toLowerCase()),
    );
    if (added) return added.hash;
    throw new QbtError('qBittorrent did not report the added torrent', 0);
  }

  const client: TorrentClient = {
    login,

    addTorrent,

    async info(hashes?: string | string[]) {
      let query = '';
      if (hashes !== undefined) {
        const list = Array.isArray(hashes) ? hashes : [hashes];
        if (list.length === 0) return [];
        query = `?hashes=${encodeURIComponent(joinHashes(list))}`;
      }
      const res = await request(`/api/v2/torrents/info${query}`);
      const body = await listBody(res);
      return body.map((raw: Record<string, unknown>) => ({
        hash: asText(raw.hash),
        name: asText(raw.name),
        state: asText(raw.state),
        progress: asNumber(raw.progress),
        size: asNumber(raw.size),
        completed: asNumber(raw.completed),
        amount_left: asNumber(raw.amount_left),
        eta: asNumber(raw.eta),
        save_path: asText(raw.save_path),
        content_path: asText(raw.content_path),
        category: asText(raw.category),
        ratio: asNumber(raw.ratio),
        seeding_time: asNumber(raw.seeding_time),
      }));
    },

    async files(hash: string) {
      const res = await request(
        `/api/v2/torrents/files?hash=${encodeURIComponent(hash)}`,
      );
      const body = await listBody(res);
      return body.map((raw: Record<string, unknown>) => ({
        name: asText(raw.name),
        size: asNumber(raw.size),
      }));
    },

    async start(hashes: string | string[]) {
      await request('/api/v2/torrents/start', {
        method: 'POST',
        body: new URLSearchParams({ hashes: joinHashes(hashes) }),
      });
    },

    async stop(hashes: string | string[]) {
      await request('/api/v2/torrents/stop', {
        method: 'POST',
        body: new URLSearchParams({ hashes: joinHashes(hashes) }),
      });
    },

    async forceStart(hashes: string | string[], value = true) {
      await request('/api/v2/torrents/setForceStart', {
        method: 'POST',
        body: new URLSearchParams({
          hashes: joinHashes(hashes),
          value: value ? 'true' : 'false',
        }),
      });
    },

    async delete(hashes: string | string[], deleteFiles = false) {
      await request('/api/v2/torrents/delete', {
        method: 'POST',
        body: new URLSearchParams({
          hashes: joinHashes(hashes),
          deleteFiles: deleteFiles ? 'true' : 'false',
        }),
      });
    },
  };

  return client;
}
