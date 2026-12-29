import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** Source with comments removed, so prose never satisfies an assertion. */
function source(path: string): string {
  return readFileSync(
    new URL(`../src/${path}`, import.meta.url),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '');
}

const vhs = source('vhs.css');
const themes = source('themes.css');
const topBar = source('components/TopBar.tsx');
const cassette = source('components/VhsCassette.tsx');

const CLASSIC = "[data-theme='classic']";

/** Declarations of every rule that lists exactly `selector`. */
function rule(css: string, selector: string): string {
  const bodies: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(',').map((s) => s.trim().replace(/\s+/g, ' '));
    if (selectors.includes(selector)) bodies.push(m[2]);
  }
  if (bodies.length === 0) throw new Error(`rule not found: ${selector}`);
  return bodies.join('\n');
}

describe('List shelf controls and motion', () => {
  it('uses the standard trailer close button for an open list', () => {
    expect(source('components/VhsCollection.tsx')).toMatch(
      /className="btn btn--ghost vhs-collection__close"[^>]*>\s*✕ Close\s*<\/button>/,
    );
  });

  it('hides list arrows on phones while keeping the track scrollable', () => {
    const phone = '@media (max-width: 600px), (max-height: 500px) and (pointer: coarse)';
    expect(vhs.split(phone)[1]).toMatch(/\.vhs-shelf__arrow\s*\{\s*display: none;/);
    expect(rule(vhs, '.vhs-shelf__track')).toContain('overflow-x: auto');
  });

  it('overlays arrows without reserving a slot for a hidden arrow', () => {
    expect(rule(vhs, '.vhs-shelf__arrow')).toContain('position: absolute');
    expect(rule(vhs, '.vhs-shelf__arrow--prev')).toContain('left: 0');
    expect(rule(vhs, '.vhs-shelf__arrow--next')).toContain('right: 0');
  });

  it('runs both Classic film edges in sync on preview and selection only', () => {
    for (const state of ['active', 'preview']) {
      for (const edge of ['before', 'after']) {
        const selector = `${CLASSIC} .vhs--${state} .vhs__body::${edge}`;
        expect(rule(vhs, selector)).toContain('animation: film-advance');
      }
    }
    expect(vhs).toMatch(/@media \(prefers-reduced-motion: no-preference\)\s*\{[^@]*animation: film-advance/);
    expect(vhs).toContain('background-position-x: -8cqi');
  });
});

describe('Classic brand mark (S7)', () => {
  it('draws a decorative film/play mark before the Cinema wordmark', () => {
    expect(topBar).toMatch(
      /className="topbar__brand-mark"[\s\S]*?aria-hidden="true"[\s\S]*?<\/svg>\s*Cinema/,
    );
  });

  it('uses blue, cyan and violet', () => {
    for (const color of ['#3b6fe0', '#22d3ee', '#8b5cf6']) {
      expect(topBar).toContain(color);
    }
  });

  it('shows the mark in Classic only, leaving the Videoclub logo alone', () => {
    expect(rule(themes, '.topbar__brand-mark')).toContain('display: none');
    expect(rule(themes, `${CLASSIC} .topbar__brand-mark`)).toContain(
      'display: block',
    );
    expect(themes).not.toMatch(/videoclub'\][^{]*topbar__brand-mark/);
  });
});

describe('Classic list shelf is 35mm film (S7)', () => {
  it('perforates both edges of the strip', () => {
    for (const edge of ['before', 'after']) {
      const body = rule(vhs, `${CLASSIC} .vhs__body::${edge}`);
      expect(body).toContain('data:image/svg+xml');
      expect(body).toContain('background-repeat: round no-repeat');
    }
  });

  it('divides the strip into frames', () => {
    expect(rule(vhs, `${CLASSIC} .vhs__window`)).toMatch(
      /linear-gradient\(\s*90deg/,
    );
  });

  it('removes every cassette detail', () => {
    for (const part of ['flap', 'screw', 'mark', 'reel', 'glare', 'stripe']) {
      expect(rule(vhs, `${CLASSIC} .vhs__${part}`), part).toContain(
        'display: none',
      );
    }
  });

  it('keeps the name and count readable and in the component', () => {
    expect(rule(vhs, `${CLASSIC} .vhs__name`)).toContain('transform: none');
    expect(rule(vhs, `${CLASSIC} .vhs__count`)).toContain('color: #');
    expect(cassette).toContain(
      '<span className="vhs__name">{list.name}</span>',
    );
    expect(cassette).toContain('<span className="vhs__count">{movies}</span>');
  });

  it('marks the open list and the drop target with its own accents', () => {
    const active = rule(vhs, `${CLASSIC} .vhs--active .vhs__body`);
    const drop = rule(vhs, `${CLASSIC} .vhs--drop .vhs__body`);
    expect(active).toContain('#22d3ee');
    expect(drop).toContain('#8b5cf6');
    // Drop wins over active while a movie hovers the open list.
    expect(vhs.indexOf(`${CLASSIC} .vhs--drop .vhs__body`)).toBeGreaterThan(
      vhs.indexOf(`${CLASSIC} .vhs--active .vhs__body`),
    );
    expect(rule(vhs, `${CLASSIC} .vhs__triangle`)).toContain('color: #22d3ee');
  });

  it('keeps keyboard focus visible', () => {
    expect(rule(vhs, `${CLASSIC} .vhs__button:focus-visible`)).toContain(
      'outline: 3px solid var(--focus)',
    );
  });

  it('adds no Videoclub override, so the VHS artwork is untouched', () => {
    expect(vhs).not.toContain("[data-theme='videoclub']");
    expect(rule(vhs, '.vhs__name')).toContain('transform: scaleX(0.76)');
    expect(rule(vhs, '.vhs--active .vhs__body')).toContain('#ff2b45');
  });
});
