import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatePill } from '../src/components/StatePill';
import type { MediaState, SubtitleState } from '../src/lib/api';
import { mediaBadge, subtitleBadge, type StateBadge } from '../src/lib/library';

const pill = (badge: StateBadge) =>
  renderToStaticMarkup(createElement(StatePill, { badge }));

/** Markup to text, after dropping the elements `drop` matches. */
const text = (html: string, drop: RegExp) =>
  html.replace(drop, '').replace(/<[^>]+>/g, '');
const visible = (html: string) =>
  text(
    html,
    /<span class="badge__(?:sr|icon)"[^>]*>[^<]*<\/span>/g,
  );
const spoken = (html: string) =>
  text(html, /<span[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g);
const icon = (html: string) =>
  html.match(/class="badge__icon" aria-hidden="true">([^<]*)</)?.[1];

describe('short media badges (S15)', () => {
  it.each<[MediaState, string, string, string, string]>([
    ['requested', 'Requested', 'Requested', '…', 'busy'],
    ['searching', 'Searching', 'Searching for a release', '…', 'busy'],
    ['downloading', 'Downloading', 'Downloading', '↓', 'busy'],
    ['importing', 'Importing', 'Importing', '⇩', 'busy'],
    ['ready', 'Ready', 'Ready', '▶', 'ready'],
    ['no-torrent-found', 'No release', 'No release found', '⚠', 'warn'],
    ['stalled', 'Stalled', 'Download stalled', '⚠', 'warn'],
    ['rejected', 'Rejected', 'Release rejected', '⊘', 'error'],
    ['failed', 'Failed', 'Failed', '✕', 'error'],
    ['not-downloaded', 'Not started', 'Not downloaded', '＋', 'muted'],
  ])('%s reads "%s"', (state, short, full, glyph, tone) => {
    const html = pill(mediaBadge(state));
    expect(visible(html)).toBe(short);
    expect(spoken(html)).toBe(full);
    expect(icon(html)).toBe(glyph);
    expect(html).toContain(`class="badge badge--${tone}"`);
  });
});

describe('short subtitle badges (S15)', () => {
  it.each<[SubtitleState, string, string, string]>([
    ['pending', 'Pending', 'Subtitles pending', 'busy'],
    ['searching', 'Searching', 'Looking for subtitles', 'busy'],
    ['syncing', 'Syncing', 'Syncing subtitles', 'busy'],
    ['translating', 'Translating', 'Translating subtitles', 'busy'],
    ['generating', 'Generating', 'Generating subtitles', 'busy'],
    ['ready', 'Ready', 'Subtitles ready', 'ready'],
    ['none', 'None', 'No subtitles', 'muted'],
    ['failed', 'Failed', 'Subtitles failed', 'error'],
  ])('%s reads "%s" with CC', (state, short, full, tone) => {
    const html = pill(subtitleBadge(state));
    expect(visible(html)).toBe(short);
    expect(spoken(html)).toBe(full);
    expect(icon(html)).toBe('CC');
    expect(html).toContain(`class="badge badge--${tone}"`);
    expect(html).toContain(`title="${full}"`);
  });
});

describe('other badges (S15)', () => {
  it.each(['Checking…', 'Check failed', 'Not found', '3 available'])(
    'leaves the releases text "%s" and its icon alone',
    (label) => {
      const html = pill({ kind: 'media', tone: 'warn', label, icon: '⚠' });
      expect(html).toBe(
        `<span class="badge badge--warn"><span class="badge__icon" aria-hidden="true">⚠</span>${label}</span>`,
      );
    },
  );

  it('still shows a state added by a later backend', () => {
    const html = pill(mediaBadge('paused' as MediaState));
    expect(visible(html)).toBe('paused');
    expect(spoken(html)).toBe('paused');
  });
});

describe('badge and status styles (S11–S13)', () => {
  const read = (name: string) =>
    readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
  const grid = read('library-grid.css');
  const panel = read('movie-status.css');
  const rule = (css: string, selector: string) =>
    css.split(`\n${selector} {`)[1]?.split('}')[0] ?? '';

  it.each([
    ['Library', grid, '.libcard .libcard__states .badge'],
    ['Detail', panel, '.mstat .mstat__row .badge'],
  ])('keeps %s badges small, on one line, never cut', (_, css, selector) => {
    // Three classes beat the two of the Videoclub and compact-grid rules.
    const body = rule(css, selector);
    expect(body).toMatch(/font-size: 0\.66rem/);
    expect(body).toMatch(/white-space: nowrap/);
    expect(body).toMatch(/overflow: visible/);
    expect(body).not.toMatch(/ellipsis|anywhere/);
  });

  it.each([
    ['Library', grid, '.libcard .badge__sr'],
    ['Detail', panel, '.mstat .badge__sr'],
  ])('hides the full %s label visually only', (_, css, selector) => {
    expect(rule(css, selector)).toMatch(/clip-path: inset\(50%\)/);
    expect(rule(css, selector)).not.toMatch(/display: none|visibility/);
  });

  it('gives Status a themed surface', () => {
    expect(rule(panel, '.mstat')).toMatch(/--mstat-bg: linear-gradient/);
    const paper = rule(panel, "[data-theme='videoclub'] .mstat");
    expect(paper).toMatch(/--mstat-bg: var\(--panel\)/);
    expect(paper).toMatch(/--text: #2a2018/);
    expect(paper).toMatch(/--muted: #5b4a36/);
    expect(paper).toMatch(/border: 3px solid #0b0716/);
    expect(paper).toMatch(/box-shadow: 6px 6px 0/);
  });

  it('spans the Download details over the whole row', () => {
    expect(rule(panel, '.mstat__detail')).toMatch(/grid-column: 1 \/ -1/);
  });
});
