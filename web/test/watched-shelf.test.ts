import { afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { movieHref, parseRoute, watchedHref } from '../src/lib/routes';
import {
  API_PATHS,
  api,
  watchedOverviewPath,
  type WatchedFilm,
  type WatchedOverview,
} from '../src/lib/api';
import {
  groupByDecade,
  topCount,
  watchedHours,
} from '../src/lib/watched-shelf';
import { WatchedKpis } from '../src/components/WatchedKpis';
import { WatchedShelf } from '../src/components/WatchedShelf';
import { WatchedPiece } from '../src/components/WatchedPiece';
import { WatchedLightbox } from '../src/components/WatchedLightbox';

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

function stubFetch(body: unknown, status = 200): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const film = (
  tmdbId: number,
  title: string,
  year: number | null,
  extra: Partial<WatchedFilm> = {},
): WatchedFilm => ({
  tmdbId,
  title,
  year,
  runtime: 132,
  genres: ['Drama', 'Thriller'],
  country: 'KR',
  rating: 8.5,
  posterPath: '/poster.jpg',
  directors: ['Bong Joon-ho'],
  cast: ['Song Kang-ho'],
  ...extra,
});

const overview: WatchedOverview = {
  total: 50,
  withMeta: 50,
  minutes: 6386,
  genres: [
    { name: 'Drama', count: 23 },
    { name: 'Thriller', count: 13 },
  ],
  directors: [
    { name: 'Denis Villeneuve', count: 3 },
    { name: 'Park Chan-wook', count: 3 },
    { name: 'Bong Joon-ho', count: 2 },
  ],
  actors: [
    { name: 'Ricardo Darín', count: 2 },
    { name: 'Song Kang-ho', count: 2 },
    { name: 'Tang Wei', count: 2 },
  ],
  films: [film(496243, 'Parasite', 2019)],
};

describe('watched route (T2)', () => {
  it('parses /watched and builds its href', () => {
    expect(parseRoute('/watched')).toEqual({ name: 'watched' });
    expect(parseRoute('/watched/')).toEqual({ name: 'watched' });
    expect(watchedHref()).toBe('/watched');
    expect(parseRoute(watchedHref())).toEqual({ name: 'watched' });
  });
});

describe('watched overview api (T2)', () => {
  it('fetches /api/library/watched/overview bypassing the cache', async () => {
    const calls = stubFetch(overview);

    await expect(api.watchedOverview()).resolves.toEqual(overview);

    expect(watchedOverviewPath).toBe('/api/library/watched/overview');
    expect(API_PATHS.watchedOverview).toBe('/api/library/watched/overview');
    expect(calls[0].url).toBe('/api/library/watched/overview');
    expect(calls[0].init?.cache).toBe('no-store');
    expect(calls[0].init?.credentials).toBe('same-origin');
  });
});

describe('watched KPIs (S3, S4)', () => {
  it('shows total/hours and the top genre, director and actor naming ties', () => {
    const html = renderToStaticMarkup(
      createElement(WatchedKpis, { overview }),
    );

    expect(html).toContain('50 · 106 h');
    expect(html).toContain('Films watched');
    expect(html).toContain('Top genre');
    expect(html).toContain('Drama');
    expect(html).toContain('Top director');
    expect(html).toContain('Denis Villeneuve');
    expect(html).toContain('tied with Park Chan-wook');
    expect(html).toContain('Top actor');
    expect(html).toContain('Ricardo Darín');
    expect(html).toMatch(/tied with[^<]*Song Kang-ho/);
    expect(html).toMatch(/tied with[^<]*Tang Wei/);
  });

  it('keeps one clear winner when there is no tie', () => {
    const html = renderToStaticMarkup(
      createElement(WatchedKpis, {
        overview: {
          ...overview,
          directors: [{ name: 'Bong Joon-ho', count: 4 }],
          actors: [{ name: 'Song Kang-ho', count: 2 }],
        },
      }),
    );

    expect(html).toContain('Bong Joon-ho');
    expect(html).not.toContain('tied with');
  });

  it('names every tied top count', () => {
    expect(
      topCount([
        { name: 'Drama', count: 3 },
        { name: 'Thriller', count: 3 },
        { name: 'Action', count: 1 },
      ]),
    ).toMatchObject({
      winner: 'Drama',
      count: 3,
      tiedWith: ['Thriller'],
      detail: '3 films each · tied with Thriller',
    });
  });

  it('rounds the total watch time to hours', () => {
    expect(watchedHours(6386)).toBe(106);
    expect(watchedHours(0)).toBe(0);
  });
});

describe('watched shelf by release decade (S3)', () => {
  const films = [
    film(1, 'Decade One', 2027),
    film(2, 'Decade Two', 2026),
    film(3, 'Decade Three', 2025),
    film(4, 'Decade Four', 2024),
    film(5, 'Decade Five', 2023),
    film(6, 'Decade Six', 2022),
    film(7, 'Decade Seven', 2021),
    film(8, 'Older', 1995),
    film(9, 'No Year', null),
  ];

  it('groups descending by decade with unknown years last', () => {
    const shelves = groupByDecade(films);

    expect(shelves.map((shelf) => shelf.label)).toEqual([
      'The 2020s',
      'The 1990s',
      'No release year',
    ]);
    expect(shelves[0].films.map((entry) => entry.tmdbId)).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(shelves.at(-1)?.films[0].title).toBe('No Year');
  });

  it('caps each shelf and expands the rest from a keyboard button', () => {
    const shelves = groupByDecade(films);
    const collapsed = renderToStaticMarkup(
      createElement(WatchedShelf, {
        shelf: shelves[0],
        expanded: false,
        onToggle: () => {},
      }),
    );

    expect(collapsed).toContain('The 2020s');
    expect(collapsed).toContain('7 films');
    expect(collapsed).toContain('Decade One');
    expect(collapsed).toContain('Decade Five');
    expect(collapsed).not.toContain('Decade Six');
    expect(collapsed).not.toContain('Decade Seven');
    expect(collapsed).toContain('+2 more in this decade');
    expect(collapsed).toMatch(
      /<button[^>]*aria-expanded="false"[^>]*>\+2 more in this decade<\/button>/,
    );
    expect(collapsed).toContain('aria-controls=');

    const expanded = renderToStaticMarkup(
      createElement(WatchedShelf, {
        shelf: shelves[0],
        expanded: true,
        onToggle: () => {},
      }),
    );

    expect(expanded).toContain('Decade Six');
    expect(expanded).toContain('Decade Seven');
    expect(expanded).not.toContain('+2 more in this decade');
    expect(expanded).toMatch(/aria-expanded="true"/);
  });
});

describe('watched piece theme variants (S3, S5)', () => {
  it('renders one DOM carrying both cassette and film-frame structures', () => {
    const html = renderToStaticMarkup(
      createElement(WatchedPiece, { film: film(496243, 'Parasite', 2019) }),
    );

    expect(html).toContain('class="watchpiece"');
    expect(html).toContain('watchpiece__cassette');
    expect(html).toContain('watchpiece__film');
    expect(html).toContain('watchpiece__cover');
    expect(html).toContain('Parasite');
    expect(html).toContain('2019');
    expect(html).toContain('https://image.tmdb.org/t/p/w342/poster.jpg');
  });

  it('keeps a graceful poster fallback', () => {
    const html = renderToStaticMarkup(
      createElement(WatchedPiece, {
        film: film(1, 'No Art', 2000, { posterPath: null }),
      }),
    );

    expect(html).not.toContain('<img');
    expect(html).toContain('No poster');
  });

  it('gates the cassette and film variants with the theme CSS and tokens only', () => {
    const styles = readFileSync(
      new URL('../src/styles.css', import.meta.url),
      'utf8',
    );
    const themes = readFileSync(
      new URL('../src/themes.css', import.meta.url),
      'utf8',
    );

    expect(styles).toMatch(/\.watchpiece__film\b/);
    expect(styles).toMatch(/\.watchpiece__cassette\s*\{[^}]*display:\s*none/);
    expect(themes).toMatch(
      /\[data-theme='videoclub'\]\s+\.watchpiece__cassette\b/,
    );
    expect(themes).toMatch(
      /\[data-theme='videoclub'\]\s+\.watchpiece__film\s*\{[^}]*display:\s*none/,
    );
    expect(styles).toContain('prefers-reduced-motion: reduce');

    const watchedRules = styles.slice(
      styles.indexOf('/* --- watched shelf (T2'),
    );
    expect(watchedRules).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(watchedRules).not.toMatch(/font-family:(?!\s*var\()/);
  });
});

describe('watched lightbox (S3, S4)', () => {
  const sample = film(496243, 'Parasite', 2019, {
    runtime: 132,
    country: 'KR',
    rating: 8.5,
    genres: ['Thriller', 'Drama'],
    directors: ['Bong Joon-ho'],
    cast: ['Song Kang-ho', 'Choi Woo-shik'],
    posterPath: '/parasite.jpg',
  });

  it('renders a native dialog with poster, facts, chips, credits and actions', () => {
    const html = renderToStaticMarkup(
      createElement(WatchedLightbox, {
        film: sample,
        onClose: () => {},
        removing: false,
        error: null,
      }),
    );

    expect(html).toContain('<dialog');
    expect(html).toContain('class="watchlb"');
    expect(html).toContain('aria-labelledby="watchlb-title"');
    expect(html).toContain('https://image.tmdb.org/t/p/w342/parasite.jpg');
    expect(html).toContain('id="watchlb-title"');
    expect(html).toContain('>Parasite<');
    expect(html).toContain('2019');
    expect(html).toContain('2 h 12 min');
    expect(html).toContain('KR');
    expect(html).toContain('TMDB 8.5');
    expect(html).toContain('Thriller');
    expect(html).toContain('Drama');
    expect(html).toContain('Bong Joon-ho');
    expect(html).toContain('Song Kang-ho');
    expect(html).toContain('Choi Woo-shik');
    expect(html).toContain(`href="${movieHref(496243)}"`);
    expect(html).toContain('Go to movie');
    expect(html).toContain('Remove from watched');
    expect(html).toContain('aria-label="Close poster"');
  });

  it('never renders a watched/marking date anywhere', () => {
    const html = renderToStaticMarkup(
      createElement(WatchedLightbox, { film: sample, onClose: () => {} }),
    );
    expect(html).not.toMatch(/watchedAt|watched on|marked as|mark(ing)? date/i);

    const piece = renderToStaticMarkup(
      createElement(WatchedPiece, { film: sample }),
    );
    expect(piece).not.toMatch(
      /watchedAt|watched on|marked as|mark(ing)? date/i,
    );
  });

  it('falls back gracefully without a poster', () => {
    const html = renderToStaticMarkup(
      createElement(WatchedLightbox, {
        film: { ...sample, posterPath: null },
        onClose: () => {},
      }),
    );

    expect(html).not.toContain('<img');
    expect(html).toContain('No poster');
    expect(html).toContain('Parasite');
  });
});
