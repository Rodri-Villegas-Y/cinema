import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BackLink,
  BookmarkToggle,
  DetailActions,
} from '../src/components/DetailActions';
import { MovieStatus } from '../src/components/MovieStatus';
import { ListsMenu } from '../src/components/ListsMenu';
import { OptionsMenu } from '../src/components/OptionsMenu';
import type { Availability, LibraryItem } from '../src/lib/api';
import type { AsyncState } from '../src/lib/use-async';

const noop = () => {};

function ready(releases: number): AsyncState<Availability> {
  return {
    status: 'ready',
    data: {
      available: releases > 0,
      candidates: Array.from({ length: releases }, () => ({})),
    } as unknown as Availability,
  };
}

function item(extra: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 1,
    mediaState: 'downloading',
    subtitleState: 'none',
    progress: {
      percent: 40,
      downloadedBytes: 400,
      totalBytes: 1000,
      etaSeconds: 60,
    },
    ...extra,
  } as unknown as LibraryItem;
}

const status = (
  availability: AsyncState<Availability>,
  tracked: LibraryItem | null = null,
) =>
  renderToStaticMarkup(
    createElement(MovieStatus, { availability, tracked }),
  );

const text = (html: string) => html.replace(/<[^>]+>/g, '|');

const items = (html: string) =>
  [...html.matchAll(/<li class="mstat__row">(.*?)<\/li>/g)].map((m) => m[1]);

/** Each status row as `[tone, visible text]`. */
const rows = (html: string) =>
  [...html.matchAll(/<li class="mstat__row">(.*?)<\/li>/g)].map((m) => [
    m[1].match(/class="badge badge--(\w+)"/)?.[1],
    // The row head: the Download details and the spoken label stay out.
    text(
      m[1]
        .split('<div class="mstat__detail">')[0]
        .replace(/<span class="badge__sr">[^<]*<\/span>/g, ''),
    )
      .replace(/\|+/g, '|')
      .replace(/^\||\|$/g, ''),
  ]);

describe('MovieStatus (S10, Detail)', () => {
  it.each<[string, AsyncState<Availability>, string, string]>([
    ['loading', { status: 'loading' }, 'muted', '…|Checking…'],
    [
      'error',
      { status: 'error', error: new Error('x') },
      'error',
      '⚠|Check failed',
    ],
    ['nothing found', ready(0), 'warn', '⚠|Not found'],
    ['one release', ready(1), 'ready', '✓|1 available'],
    ['two releases', ready(2), 'ready', '✓|2 available'],
  ])('shows %s as a themed badge', (_, state, tone, value) => {
    const html = status(state);
    expect(html).toContain('role="status"');
    expect(rows(html)[0]).toEqual([tone, `Releases|${value}`]);
    expect(html.match(/class="badge badge--/g)).toHaveLength(3);
    expect(html).not.toMatch(/mstat__(dot|value|badge|movie|divider)/);
    expect(
      html.match(/<svg class="mstat__icon"[^>]*aria-hidden="true"/g),
    ).toHaveLength(3);
  });

  it('keeps all three rows for an untracked movie, without progress', () => {
    const html = status(ready(0));
    expect(rows(html).slice(1)).toEqual([
      ['muted', 'Download|＋|Not started'],
      ['muted', 'Subtitles|CC|None'],
    ]);
    expect(html).not.toMatch(/progressbar|mstat__detail/);
  });

  it('shows the progress inside the Download row, before Subtitles', () => {
    const html = status(ready(2), item({ subtitleState: 'pending' }));
    expect(rows(html).slice(1)).toEqual([
      ['busy', 'Download|↓|Downloading'],
      ['busy', 'Subtitles|CC|Pending'],
    ]);
    expect(html.match(/role="progressbar"/g)).toHaveLength(1);
    const [releases, download, subtitles] = items(html);
    expect(download).toMatch(
      /<\/span><div class="mstat__detail">.*role="progressbar"/,
    );
    expect(releases + subtitles).not.toMatch(/mstat__detail|progressbar/);
  });

  it('keeps error and upgrade progress in the Download row', () => {
    const html = status(
      ready(1),
      item({
        error: 'boom',
        progress: undefined,
        upgrade: {
          state: 'downloading',
          quality: '1080p',
          progress: {
            percent: 10,
            downloadedBytes: 1,
            totalBytes: 10,
            etaSeconds: null,
          },
        },
      } as unknown as Partial<LibraryItem>),
    );
    const download = items(html)[1];
    expect(download).toContain('boom');
    expect(download).toContain('Upgrading to 1080p…');
    expect(download).toContain('role="progressbar"');
    expect(html.match(/role="progressbar"/g)).toHaveLength(1);
  });
});

function actions(
  playable: boolean,
  { requesting = false, trailer = true } = {},
) {
  return renderToStaticMarkup(
    createElement(DetailActions, {
      playable,
      requesting,
      onPlay: noop,
      onDownload: noop,
      onTrailer: trailer ? noop : null,
      children: createElement('button', { type: 'button' }, 'UTILITY'),
    }),
  );
}

const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) =>
    m[1].replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, ''),
  );

describe('DetailActions row (S9)', () => {
  it('orders Download, Trailer, separator, utilities', () => {
    const html = actions(false);
    expect(buttons(html)).toEqual(['Download', 'Trailer', 'UTILITY']);
    expect(html).toMatch(
      /Trailer<\/button><span class="detail__separator" aria-hidden="true"><\/span><button/,
    );
    expect(html).toContain('btn--ghost');
  });

  it('puts Play first, alone as the primary action', () => {
    const html = actions(true);
    expect(buttons(html)).toEqual(['Play', 'Trailer', 'UTILITY']);
    expect(html.match(/btn--primary/g)).toHaveLength(1);
  });

  it('keeps the busy Download state and omits a missing trailer', () => {
    const html = actions(false, { requesting: true, trailer: false });
    expect(buttons(html)).toEqual(['Requesting…', 'UTILITY']);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*?Requesting…/);
  });

  it('offers Back as a link-like button', () => {
    const html = renderToStaticMarkup(
      createElement(BackLink, { onBack: noop }),
    );
    expect(html).toContain('class="detail__back"');
    expect(buttons(html)).toEqual(['‹ Back']);
  });

  it.each([
    [true, 'In library', 'Remove Alien from library', 'true'],
    [false, 'Add to library', 'Add Alien to library', 'false'],
  ])(
    'draws a bookmark toggle (in library: %s)',
    (inLibrary, label, name, on) => {
      const html = renderToStaticMarkup(
        createElement(BookmarkToggle, {
          inLibrary,
          title: 'Alien',
          busy: false,
          onToggle: noop,
        }),
      );
      expect(buttons(html)).toEqual([label]);
      expect(html).toContain(`aria-label="${name}"`);
      expect(html).toContain(`aria-pressed="${on}"`);
      expect(html).toContain('detail__icon');
    },
  );
});

describe('menu triggers (S9)', () => {
  it('keep accessible menu triggers with decorative icons', () => {
    const lists = renderToStaticMarkup(
      createElement(ListsMenu, {
        lists: [],
        memberIds: [],
        busy: false,
        onToggle: noop,
      }),
    );
    const options = renderToStaticMarkup(
      createElement(OptionsMenu, {
        items: [{ id: 'a', label: 'A', onSelect: noop }],
      }),
    );
    for (const html of [lists, options]) {
      expect(html).toContain('aria-haspopup="menu"');
      expect(html).toContain('aria-expanded="false"');
      expect(html).not.toContain('▾');
    }
    expect(lists).toMatch(
      /<svg class="dropdown__caret"[^>]*aria-hidden="true"/,
    );
    expect(lists).toContain('detail__icon');
    expect(text(lists)).toContain('Add to list');
    // S9: a square ellipsis button, named for assistive technology.
    expect(options).toContain('aria-label="Options"');
    expect(options).toContain('detail__icon');
    expect(text(options)).not.toContain('Options');
  });
});

describe('detail.css', () => {
  it('only styles the movie detail', () => {
    const css = readFileSync(
      new URL('../src/detail.css', import.meta.url),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) =>
      m[1].split(',').map((s) => s.trim()),
    );
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) {
      expect(selector).toMatch(/^(\[data-theme='videoclub'\] )?\.detail[ _.]/);
    }
  });
});
