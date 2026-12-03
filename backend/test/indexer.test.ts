import { describe, it, expect } from 'vitest';
import { createIndexer, type IndexerFetch } from '../src/indexer.js';

const GB = 1024 ** 3;
const BASE = 'https://prowlarr.test';
const KEY = 'prowlarr-key';

/**
 * The live Prowlarr/YTS response for a "Blade Runner" title search: it mixes
 * the 1982 film with its sequels and the anime adaptation, and every release
 * carries its own tmdbId/imdbId. Only the 1982 film may survive.
 */
const BR_1982 = {
  guid: 'yts-br-1982',
  title: 'Blade Runner (1982) [1080p] [BluRay] [5.1] [YTS.MX]',
  size: 2 * GB,
  seeders: 34,
  leechers: 3,
  protocol: 'torrent',
  imdbId: 'tt0083658',
  tmdbId: 78,
  downloadUrl: 'https://prowlarr.test/1/download?apikey=key&link=torrent',
  magnetUrl: 'https://prowlarr.test/1/download?apikey=key&link=magnet',
  infoHash: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333',
  fileName: 'Blade.Runner.1982.1080p.BluRay.x264.YIFY.mp4',
  indexer: 'YTS',
};

const BR_2049 = {
  ...BR_1982,
  guid: 'yts-br-2049',
  title: 'Blade Runner 2049 (2017) [1080p] [BluRay] [5.1] [YTS.MX]',
  imdbId: 'tt1856101',
  tmdbId: 335984,
  infoHash: 'BBBBCCCCDDDDEEEEFFFF00001111222233334444',
};

const BR_2036 = {
  ...BR_1982,
  guid: 'yts-br-2036',
  title: 'Blade Runner 2036 Nexus Dawn (2017) [1080p] [WEBRip] [YTS.MX]',
  imdbId: 'tt7393124',
  tmdbId: 461052,
  infoHash: 'CCCCDDDDEEEEFFFF000011112222333344445555',
};

const BR_ANIME = {
  ...BR_1982,
  guid: 'yts-br-anime',
  title: 'Burêdo rannâ Burakku auto 2022 (2017) [720p] [WEBRip] [YTS.MX]',
  imdbId: 'tt7393624',
  tmdbId: 453657,
  infoHash: 'DDDDEEEEFFFF0000111122223333444455556666',
};

/** The same movie from an indexer that sends no ids at all (scene name). */
const BR_1982_NOID = {
  guid: 'scene-br-1982',
  title: 'Blade.Runner.1982.1080p.BluRay.x264-YIFY',
  size: 2 * GB,
  seeders: 12,
  leechers: 1,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/dl/1982',
  infoHash: 'EEEEFFFF00001111222233334444555566667777',
  indexer: 'SceneIndexer',
};

/** A scene release of the sequel: no ids, only the year can reject it. */
const BR_2049_NOID = {
  ...BR_1982_NOID,
  guid: 'scene-br-2049',
  title: 'Blade.Runner.2049.2017.1080p.BluRay.x264-YIFY',
  infoHash: 'FFFF000011112222333344445555666677778888',
};

const BLADE_RUNNER_SET = [
  BR_1982,
  BR_2049,
  BR_2036,
  BR_ANIME,
  BR_1982_NOID,
  BR_2049_NOID,
];

interface Stub {
  calls: URL[];
  fetch: IndexerFetch;
}

/** Prowlarr stub: answers each search term from `releases`. */
function stub(releases: unknown[] | ((query: string) => unknown[])): Stub {
  const calls: URL[] = [];
  const fetch: IndexerFetch = async (input) => {
    const url = new URL(input);
    calls.push(url);
    const query = url.searchParams.get('query') ?? '';
    const body = typeof releases === 'function' ? releases(query) : releases;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, fetch };
}

function queries(stubCalls: URL[]): string[] {
  return stubCalls.map((url) => url.searchParams.get('query') ?? '');
}

describe('indexer: query order', () => {
  it('searches imdbid first when the IMDb id is known', async () => {
    const prowlarr = stub((query) =>
      query === 'imdbid:tt0083658' ? [BR_1982] : BLADE_RUNNER_SET,
    );
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      tmdbId: 78,
      imdbId: 'tt0083658',
      year: 1982,
      title: 'Blade Runner',
    });

    // YTS only supports `q` and `imdbId` for movies: the id search is exact,
    // so the title search must never run.
    expect(queries(prowlarr.calls)).toEqual(['imdbid:tt0083658']);
    expect(candidates.map((c) => c.title)).toEqual([BR_1982.title]);
  });

  it('falls back to tmdbid and then the sanitized title', async () => {
    const prowlarr = stub((query) =>
      query === 'Blade Runner (1982)' || query === 'Blade Runner'
        ? [BR_1982]
        : [],
    );
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      tmdbId: 78,
      year: 1982,
      title: 'Blade Runner',
    });

    expect(queries(prowlarr.calls)).toEqual(['tmdbid:78', 'Blade Runner']);
    expect(candidates.map((c) => c.title)).toEqual([BR_1982.title]);
  });
});

describe('indexer: release identity filtering', () => {
  it('keeps only the requested movie out of the Blade Runner set', async () => {
    const prowlarr = stub(BLADE_RUNNER_SET);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      tmdbId: 78,
      imdbId: 'tt0083658',
      year: 1982,
      title: 'Blade Runner',
    });

    const titles = candidates.map((c) => c.title).sort();
    expect(titles).toEqual([BR_1982.title, BR_1982_NOID.title].sort());
  });

  it('drops a release carrying another tmdb id', async () => {
    const prowlarr = stub([BR_2049]);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      tmdbId: 78,
      year: 1982,
      title: 'Blade Runner',
    });

    expect(candidates).toEqual([]);
  });

  it('drops a release carrying another imdb id', async () => {
    const prowlarr = stub([{ ...BR_2049, tmdbId: 0 }]);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      tmdbId: 78,
      imdbId: 'tt0083658',
      year: 2017,
      title: 'Blade Runner',
    });

    expect(candidates).toEqual([]);
  });

  it('ignores zero ids but rejects years more than one apart', async () => {
    const prowlarr = stub([
      { ...BR_1982_NOID, title: 'Blade.Runner.1983.1080p.BluRay.x264-YIFY' },
      { ...BR_2049_NOID },
    ]);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      tmdbId: 78,
      imdbId: 'tt0083658',
      year: 1982,
      title: 'Blade Runner',
    });

    // ±1 year is tolerated (release dates disagree upstream), 2017 is not.
    expect(candidates.map((c) => c.title)).toEqual([
      'Blade.Runner.1983.1080p.BluRay.x264-YIFY',
    ]);
  });

  it('keeps every release when the request carries no year', async () => {
    const prowlarr = stub([BR_1982_NOID, BR_2049_NOID]);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({ title: 'Blade Runner' });

    expect(candidates).toHaveLength(2);
  });
});

describe('indexer: downloadable source fields', () => {
  it('carries the Prowlarr magnet proxy url and the info hash', async () => {
    const prowlarr = stub([BR_1982]);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const [candidate] = await indexer.search({ tmdbId: 78, title: 'Blade' });

    expect(candidate).toMatchObject({
      magnetUrl: BR_1982.magnetUrl,
      downloadUrl: BR_1982.downloadUrl,
      // Normalized so dedupe and qBittorrent comparisons agree.
      infoHash: BR_1982.infoHash.toLowerCase(),
      indexer: 'YTS',
    });
  });

  it('returns null when the indexer has no magnet url', async () => {
    const prowlarr = stub([BR_1982_NOID]);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const [candidate] = await indexer.search({ title: 'Blade Runner' });

    expect(candidate.magnetUrl).toBeNull();
  });
});

describe('indexer: releases the picker shows (S1)', () => {
  /** Always rejected by the profile rules, but a user may still choose it. */
  const CAM_RELEASE = {
    ...BR_1982_NOID,
    guid: 'scene-br-1982-cam',
    title: 'Blade.Runner.1982.HDCAM.x264-BAD',
    infoHash: 'AAAA0000BBBB1111CCCC2222DDDD3333EEEE4444',
  };

  it('drops an always-rejected release unless the caller asks for it', async () => {
    const prowlarr = stub([BR_1982, CAM_RELEASE]);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const picked = await indexer.search({ tmdbId: 78, title: 'Blade Runner' });
    expect(picked.map((c) => c.title)).toEqual([BR_1982.title]);
    expect(picked[0].rejectedReason).toBeNull();

    // A separate cache entry: the request flow must never see the rejected
    // releases just because the picker asked for them.
    const all = await indexer.search(
      { tmdbId: 78, title: 'Blade Runner' },
      { includeRejected: true },
    );
    expect(all.map((c) => c.title).sort()).toEqual(
      [BR_1982.title, CAM_RELEASE.title].sort(),
    );

    const cam = all.find((c) => c.title === CAM_RELEASE.title);
    expect(cam?.rejectedReason).toBe('CAM release');
    expect(cam?.score).toBe(Number.NEGATIVE_INFINITY);
    expect(cam?.infoHash).toBe(CAM_RELEASE.infoHash.toLowerCase());
    // The listing is best-first, so a rejected release sorts last.
    expect(all[all.length - 1].title).toBe(CAM_RELEASE.title);
    expect(queries(prowlarr.calls)).toEqual(['tmdbid:78', 'tmdbid:78']);
  });
});
