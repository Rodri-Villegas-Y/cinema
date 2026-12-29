import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LibraryCard } from '../src/components/LibraryCard';
import { VhsMovieGrid } from '../src/components/VhsMovieGrid';
import { api, type LibraryItem } from '../src/lib/api';

// The router reads the location when its module loads.
vi.hoisted(() => {
  vi.stubGlobal('window', { location: { pathname: '/library', search: '' } });
});

const noop = () => {};

const item = (id: number, extra: Partial<LibraryItem> = {}): LibraryItem =>
  ({
    id,
    tmdbId: 100 + id,
    title: `Movie ${id}`,
    year: 1999,
    posterPath: null,
    mediaState: 'ready',
    subtitleState: 'none',
    listIds: [],
    ...extra,
  }) as unknown as LibraryItem;

const card = (extra: Partial<LibraryItem> = {}) =>
  renderToStaticMarkup(
    createElement(LibraryCard, { item: item(1, extra), onDownload: noop }),
  );

/** The badge block of a card: a plain `div`, so it holds only its pills. */
const states = (html: string) =>
  html.match(/<div class="libcard__states">(.*?)<\/div>/)?.[1] ?? '';

const expectStatic = (html: string) => {
  expect(html).not.toContain('aria-expanded');
  expect(html).not.toContain('aria-controls');
  expect(html).not.toContain('libcard__status');
  expect(html).not.toContain('libcard__chevron');
  expect(html).not.toContain('libpanel');
  expect(html).not.toContain('mstat');
};

describe('LibraryCard badges (S10)', () => {
  it('shows the media and subtitle pills as static content', () => {
    const html = card();
    expect(states(html)).toMatch(
      /^<span class="badge badge--ready">.*Ready<\/span><span class="badge badge--muted" title="No subtitles">.*>None<\/span><span class="badge__sr">No subtitles<\/span><\/span>$/,
    );
    expect(states(html)).not.toContain('<button');
    expectStatic(html);
  });

  it('keeps poster, title and the primary action', () => {
    const html = card();
    expect(html.match(/title="Open Movie 1"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Play Movie 1"');
    expect(card({ mediaState: 'not-downloaded' })).toContain(
      'aria-label="Download Movie 1"',
    );
  });
});

describe('library grid with lists (S10)', () => {
  it('keeps draggable static cards and asks for no availability', () => {
    const availability = vi.spyOn(api, 'availability');
    const html = renderToStaticMarkup(
      createElement(VhsMovieGrid, {
        items: [1, 2, 3].map((id) => item(id)),
        watched: new Set<number>(),
        onDownload: noop,
      }),
    );
    expect(html).toContain('class="libgrid vhs-movies"');
    expect(html.match(/class="vhs-movie" draggable="true"/g)).toHaveLength(3);
    expect(html.match(/class="libcard__states"/g)).toHaveLength(3);
    expectStatic(html);
    expect(availability).not.toHaveBeenCalled();
    availability.mockRestore();
  });
});

describe('library-grid.css (S10)', () => {
  const css = readFileSync(
    new URL('../src/library-grid.css', import.meta.url),
    'utf8',
  );

  it('stacks the pills on one line each, the CC icon included', () => {
    expect(css).toMatch(
      /\.libcard \.libcard__states \{[^}]*flex-direction: column/,
    );
    expect(css).toMatch(
      /\.libcard \.libcard__states \.badge \{[^}]*white-space: nowrap/,
    );
    expect(css).toMatch(
      /\.libcard__states \.badge__icon \{[^}]*flex: none;[^}]*white-space: nowrap/,
    );
    expect(css).not.toMatch(/libpanel|libcard__status|libcard__chevron/);
  });
});
