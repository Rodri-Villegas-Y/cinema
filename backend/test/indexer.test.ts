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

/**
 * The Pirate Bay (live evidence L2): a text-only indexer that answers the
 * title query and sends no ids at all, so only the year in the name can tie
 * the release to the movie.
 */
const TPB_1982 = {
  guid: 'tpb-br-1982',
  title: 'Blade Runner 1982 1080p BluRay x264 DTS-HD MA 5.1-PiRaTeS',
  size: 12 * GB,
  seeders: 5,
  leechers: 1,
  protocol: 'torrent',
  downloadUrl: 'https://prowlarr.test/1/download?apikey=key&link=tpb',
  infoHash: '1111222233334444555566667777888899990000',
  indexer: 'The Pirate Bay',
};

/** A text-only hit whose name carries the requested year ±1 (1983). */
const TPB_1983 = {
  ...TPB_1982,
  guid: 'tpb-br-1983',
  title: 'Blade Runner 1983 1080p BluRay x264-PiRaTeS',
  infoHash: '2222333344445555666677778888999900001111',
};

/** A text-only hit whose name carries another movie's year (2017). */
const TPB_2017 = {
  ...TPB_1982,
  guid: 'tpb-br-2017',
  title: 'Blade Runner 2017 1080p BluRay x264-PiRaTeS',
  infoHash: '3333444455556666777788889999000011112222',
};

/** A text-only hit whose name carries no year at all. */
const TPB_NO_YEAR = {
  ...TPB_1982,
  guid: 'tpb-br-no-year',
  title: 'Blade Runner Director\u2019s Cut 1080p BluRay x264-PiRaTeS',
  infoHash: '4444555566667777888899990000111122223333',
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

describe('indexer: every term is searched and merged (S1)', () => {
  it('keeps the id-term results and the text-only indexer results', async () => {
    // The live failure (L2): YTS answers `imdbid:tt0083658`, The Pirate Bay
    // only answers the title, and the old code stopped at the first term that
    // returned anything.
    const prowlarr = stub((query) => {
      if (query === 'imdbid:tt0083658') return [BR_1982];
      if (query === 'Blade Runner') return [TPB_1982];
      return [];
    });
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

    expect(queries(prowlarr.calls)).toEqual([
      'imdbid:tt0083658',
      'tmdbid:78',
      'Blade Runner',
    ]);
    expect(candidates.map((c) => c.title).sort()).toEqual(
      [BR_1982.title, TPB_1982.title].sort(),
    );
    expect(candidates.map((c) => c.indexer).sort()).toEqual([
      'The Pirate Bay',
      'YTS',
    ]);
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

  it('queries every title variant once, sanitized and case-insensitively deduped', async () => {
    const prowlarr = stub([]);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    await indexer.search({
      tmdbId: 78,
      imdbId: 'tt0083658',
      year: 1982,
      title: 'Blade Runner',
      // The localized title, the original title and the English one, with a
      // duplicate (any case), punctuation to sanitize and empty entries.
      altTitles: ['blade runner', '  ', 'Blade.Runner', '아저씨'],
    });

    expect(queries(prowlarr.calls)).toEqual([
      'imdbid:tt0083658',
      'tmdbid:78',
      'Blade Runner',
      '아저씨',
    ]);
  });

  it('searches the title when no id is known', async () => {
    const prowlarr = stub((query) =>
      query === 'Blade Runner' ? [TPB_1982] : [],
    );
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      year: 1982,
      title: 'Blade Runner',
    });

    expect(queries(prowlarr.calls)).toEqual(['Blade Runner']);
    expect(candidates.map((c) => c.title)).toEqual([TPB_1982.title]);
  });
});

describe('indexer: merged identity (S1)', () => {
  it('keeps one candidate per info hash, preferring the id-term hit', async () => {
    const sameTorrentFromPirateBay = {
      ...TPB_1982,
      // Same torrent, reported by the text query under its own indexer.
      infoHash: BR_1982.infoHash.toUpperCase(),
      seeders: 99,
    };
    const prowlarr = stub((query) =>
      query === 'imdbid:tt0083658'
        ? [BR_1982]
        : query === 'Blade Runner'
          ? [sameTorrentFromPirateBay]
          : [],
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

    expect(candidates).toHaveLength(1);
    // The id search is the authoritative source of the release identity.
    expect(candidates[0]).toMatchObject({
      infoHash: BR_1982.infoHash.toLowerCase(),
      indexer: 'YTS',
      seeders: BR_1982.seeders,
    });
  });

  it('keeps the higher seeders when two text terms find the same hash', async () => {
    const quiet = { ...TPB_1982, seeders: 2 };
    const loud = { ...TPB_1982, seeders: 40 };
    const prowlarr = stub((query) =>
      query === 'Blade Runner' ? [quiet] : query === 'Blade Runner 1982' ? [loud] : [],
    );
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      year: 1982,
      title: 'Blade Runner',
      altTitles: ['Blade Runner (1982)'],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].seeders).toBe(40);
  });

  it('dedupes hash-less candidates by indexer and title', async () => {
    const hashless = { ...TPB_1982, infoHash: null, seeders: 7 };
    const prowlarr = stub((query) =>
      query === 'Blade Runner' || query === 'Blade Runner 1982'
        ? [hashless]
        : [],
    );
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      year: 1982,
      title: 'Blade Runner',
      altTitles: ['Blade Runner (1982)'],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].infoHash).toBeNull();
  });
});

describe('indexer: strict text matches (S2)', () => {
  function searchTextOnly(releases: unknown[]) {
    const prowlarr = stub((query) =>
      query === 'Blade Runner' ? releases : [],
    );
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });
    return indexer.search({ year: 1982, title: 'Blade Runner' });
  }

  it('drops a text-only hit whose name carries no year', async () => {
    const candidates = await searchTextOnly([TPB_NO_YEAR, TPB_1982]);
    expect(candidates.map((c) => c.title)).toEqual([TPB_1982.title]);
  });

  it('keeps a text-only hit one year off and drops one on another year', async () => {
    const candidates = await searchTextOnly([TPB_1983, TPB_2017]);
    expect(candidates.map((c) => c.title)).toEqual([TPB_1983.title]);
  });

  it('keeps a text-only hit with a year when the request carries none', async () => {
    const prowlarr = stub((query) =>
      query === 'Blade Runner' ? [TPB_NO_YEAR, TPB_2017] : [],
    );
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({ title: 'Blade Runner' });

    // Only the name without a year is unusable, not the other movie's year:
    // without a requested year there is nothing to compare against.
    expect(candidates.map((c) => c.title)).toEqual([TPB_2017.title]);
  });

  it('keeps an id-term hit without a year, exactly as before', async () => {
    const idHit = {
      ...TPB_NO_YEAR,
      imdbId: 'tt0083658',
      indexer: 'RuTor',
    };
    const prowlarr = stub((query) =>
      query === 'imdbid:tt0083658' ? [idHit] : [],
    );
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      imdbId: 'tt0083658',
      year: 1982,
      title: 'Blade Runner',
    });

    expect(candidates.map((c) => c.title)).toEqual([idHit.title]);
  });

  it('still drops a mismatched id whatever set the release came from', async () => {
    const prowlarr = stub((query) =>
      query === 'Blade Runner' ? [{ ...TPB_1982, imdbId: 'tt1856101' }] : [],
    );
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });

    const candidates = await indexer.search({
      imdbId: 'tt0083658',
      year: 1982,
      title: 'Blade Runner',
    });

    expect(candidates).toEqual([]);
  });
});

describe('indexer: resilience (S1)', () => {
  it('keeps the results of the terms that answered', async () => {
    const calls: string[] = [];
    const fetch: IndexerFetch = async (input) => {
      const url = new URL(input);
      const query = url.searchParams.get('query') ?? '';
      calls.push(query);
      if (query === 'Blade Runner 1982' || query === 'tmdbid:78') {
        return new Response('boom', { status: 500 });
      }
      if (query === 'imdbid:tt0083658') {
        return new Response(JSON.stringify([BR_1982]), { status: 200 });
      }
      if (query === 'Blade Runner') {
        return new Response(JSON.stringify([TPB_1982]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    };
    const indexer = createIndexer({ baseUrl: BASE, apiKey: KEY, fetch });

    const candidates = await indexer.search({
      tmdbId: 78,
      imdbId: 'tt0083658',
      year: 1982,
      title: 'Blade Runner',
      altTitles: ['Blade Runner (1982)'],
    });

    expect(calls).toEqual([
      'imdbid:tt0083658',
      'tmdbid:78',
      'Blade Runner',
      'Blade Runner 1982',
    ]);
    expect(candidates.map((c) => c.title).sort()).toEqual(
      [BR_1982.title, TPB_1982.title].sort(),
    );
  });

  it('throws the indexer error when every term failed', async () => {
    const fetch: IndexerFetch = async () =>
      new Response('boom', { status: 429 });
    const indexer = createIndexer({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(
      indexer.search({
        tmdbId: 78,
        imdbId: 'tt0083658',
        year: 1982,
        title: 'Blade Runner',
      }),
    ).rejects.toMatchObject({ name: 'IndexerError', status: 429 });
  });

  it('throws on a network failure of every term', async () => {
    const fetch: IndexerFetch = async () => {
      throw new Error('offline');
    };
    const indexer = createIndexer({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(
      indexer.search({ tmdbId: 78, title: 'Blade Runner' }),
    ).rejects.toMatchObject({ name: 'IndexerError', status: 0 });
  });
});

describe('indexer: cache (S1)', () => {
  it('runs one round of requests per search and keys the rejected list apart', async () => {
    const prowlarr = stub([BR_1982]);
    const indexer = createIndexer({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: prowlarr.fetch,
    });
    const query = {
      tmdbId: 78,
      imdbId: 'tt0083658',
      year: 1982,
      title: 'Blade Runner',
      altTitles: ['Blade Runner (1982)'],
    };

    await indexer.search(query);
    const afterFirst = queries(prowlarr.calls);
    expect(afterFirst).toEqual([
      'imdbid:tt0083658',
      'tmdbid:78',
      'Blade Runner',
      'Blade Runner 1982',
    ]);

    // Same search: served from the cache, no new upstream request.
    await indexer.search(query);
    expect(queries(prowlarr.calls)).toEqual(afterFirst);

    // includeRejected is a different list, so it is a different entry.
    await indexer.search(query, { includeRejected: true });
    expect(queries(prowlarr.calls).length).toBe(afterFirst.length * 2);

    // A title variant is part of the key: a different one searches again.
    await indexer.search({ ...query, altTitles: ['Blade Runner 2049'] });
    expect(queries(prowlarr.calls).slice(-1)).toEqual(['Blade Runner 2049']);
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
    expect(queries(prowlarr.calls)).toEqual([
      'tmdbid:78',
      'Blade Runner',
      'tmdbid:78',
      'Blade Runner',
    ]);
  });
});
