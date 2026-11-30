/**
 * Jellyfin API client — library refresh and item lookup.
 *
 * Only the two calls the import service needs. Jellyfin authenticates with an
 * API key sent both as the classic `MediaBrowser` authorization header and as
 * `X-Emby-Token` (either is accepted; sending both is harmless).
 *
 * `fetch` is injectable so tests never need a live Jellyfin.
 */

export type JellyfinFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export interface JellyfinOptions {
  /** Base URL, e.g. `http://jellyfin:8096` (trailing slashes ignored). */
  baseUrl: string;
  apiKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: JellyfinFetch;
}

/** An item Jellyfin reported in a library query. */
export interface JellyfinMovie {
  id: string;
  name: string;
  /** `ProviderIds.Tmdb` as reported by Jellyfin (string, maybe empty). */
  tmdbId: string;
}

/** Non-2xx answer from Jellyfin; `status` is its HTTP status. */
export class JellyfinError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'JellyfinError';
    this.status = status;
  }
}

/** Jellyfin is not configured (no API key); the caller decides what to do. */
export class JellyfinUnavailableError extends Error {
  constructor(message = 'JELLYFIN_API_KEY is not set') {
    super(message);
    this.name = 'JellyfinUnavailableError';
  }
}

export interface Jellyfin {
  /** Ask Jellyfin to scan its libraries; resolves on 2xx. */
  refreshLibrary(): Promise<void>;
  /**
   * Find the library item whose `ProviderIds.Tmdb` matches `tmdbId`.
   *
   * Jellyfin items carry no TMDB filter that is reliable across versions, so
   * the search is by title and the provider id is matched on the response.
   */
  findMovieByTmdbId(
    tmdbId: number,
    title: string,
  ): Promise<JellyfinMovie | null>;
}

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === 'object' && value !== null ? (value as Json) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** `ProviderIds.Tmdb`, tolerating an absent or lower-cased payload key. */
function providerTmdb(item: Json): string {
  const ids = asRecord(item.ProviderIds ?? item.providerIds);
  return asString(ids.Tmdb ?? ids.tmdb);
}

export function createJellyfin(options: JellyfinOptions): Jellyfin {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const apiKey = (options.apiKey ?? '').trim();
  const doFetch: JellyfinFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));

  function headers(): Record<string, string> {
    return {
      Authorization: `MediaBrowser Token="${apiKey}"`,
      'X-Emby-Token': apiKey,
    };
  }

  async function request(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    if (!apiKey) throw new JellyfinUnavailableError();
    const res = await doFetch(`${baseUrl}${path}`, {
      ...init,
      headers: { ...headers(), ...(init.headers as Record<string, string>) },
    });
    if (!res.ok) {
      throw new JellyfinError(
        `jellyfin request failed: ${res.status}`,
        res.status,
      );
    }
    return res;
  }

  return {
    async refreshLibrary(): Promise<void> {
      await request('/Library/Refresh', { method: 'POST' });
    },

    async findMovieByTmdbId(
      tmdbId: number,
      title: string,
    ): Promise<JellyfinMovie | null> {
      const query = new URLSearchParams({
        recursive: 'true',
        includeItemTypes: 'Movie',
        fields: 'ProviderIds',
        searchTerm: title,
      });
      const res = await request(`/Items?${query.toString()}`);
      const body = asRecord(await res.json());
      const items = Array.isArray(body.Items) ? body.Items : [];
      const wanted = String(tmdbId);
      for (const raw of items) {
        const item = asRecord(raw);
        if (providerTmdb(item) !== wanted) continue;
        return {
          id: asString(item.Id ?? item.id),
          name: asString(item.Name ?? item.name),
          tmdbId: wanted,
        };
      }
      return null;
    },
  };
}
