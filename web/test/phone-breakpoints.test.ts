import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { PHONE_QUERY } from '../src/lib/use-phone';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

/** The media query of the rule that hides the on-screen keypad. */
function keypadHideMedia(): string {
  const at = css.search(/@media[^{]*\{\s*\.keypad\s*\{\s*display:\s*none/);
  expect(at).toBeGreaterThanOrEqual(0);
  const start = css.lastIndexOf('@media', at + 1);
  return css.slice(start, css.indexOf('{', start)).replace(/\s+/g, ' ').trim();
}

describe('phone breakpoints (styles.css)', () => {
  it('hides the keypad only on a coarse screen that is narrow or short', () => {
    expect(keypadHideMedia()).toBe(
      '@media (hover: none) and (pointer: coarse) and (max-width: 600px), ' +
        '(hover: none) and (pointer: coarse) and (max-height: 500px)',
    );
  });

  it('the phone block uses exactly PHONE_QUERY', () => {
    expect(css).toContain(`@media ${PHONE_QUERY} {`);
  });
});

describe('every phone block uses PHONE_QUERY (review R2-008)', () => {
  const themes = readFileSync(
    new URL('../src/themes.css', import.meta.url),
    'utf8',
  );

  it('styles.css and themes.css never drift from PHONE_QUERY', () => {
    for (const source of [css, themes]) {
      const preludes = [...source.matchAll(/@media([^{]*)\{/g)]
        .map((m) => m[1].replace(/\s+/g, ' ').trim())
        .filter((q) => q.includes('600px') && !q.includes('hover'));
      expect(preludes.length).toBeGreaterThan(0);
      for (const q of preludes) expect(q).toBe(PHONE_QUERY);
    }
  });
});

/** Top-level CSS blocks (comments stripped): selector or @media prelude + body. */
function blocks(src: string): { prelude: string; body: string }[] {
  const s = src.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: { prelude: string; body: string }[] = [];
  let depth = 0;
  let start = 0;
  let open = -1;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') {
      if (depth++ === 0) open = i;
    } else if (s[i] === '}' && --depth === 0) {
      out.push({
        prelude: s.slice(start, open).replace(/\s+/g, ' ').trim(),
        body: s.slice(open + 1, i),
      });
      start = i + 1;
    }
  }
  return out;
}

const PHONE = `@media ${PHONE_QUERY}`;
const LANDSCAPE =
  '@media (max-height: 500px) and (pointer: coarse) and (orientation: landscape)';

describe('phone-only rules stay phone-only (review R2-001/R2-002/R3-003)', () => {
  const all = blocks(css);

  it('overflow clip and overscroll only under PHONE_QUERY; TV/PC body keeps hidden', () => {
    const phoneOnly = all.filter((b) =>
      /overflow-x:\s*clip|overscroll-behavior/.test(b.body),
    );
    expect(phoneOnly.length).toBeGreaterThan(0);
    for (const b of phoneOnly) expect(b.prelude).toBe(PHONE);
    expect(
      all.some((b) => b.prelude === 'body' && /overflow-x:\s*hidden/.test(b.body)),
    ).toBe(true);
  });

  it('landscape hides the bar with a selector that beats the global .player__bar', () => {
    expect(
      all.some(
        (b) =>
          b.prelude === LANDSCAPE &&
          /\.player \.player__bar\s*\{\s*display:\s*none/.test(b.body),
      ),
    ).toBe(true);
  });

  it('the lists bottom sheet exists only under PHONE_QUERY', () => {
    const sheets = all.filter((b) =>
      /\.listmenu \.dropdown__panel\s*\{[^}]*position:\s*fixed/.test(b.body),
    );
    expect(sheets.length).toBeGreaterThan(0);
    for (const b of sheets) expect(b.prelude).toBe(PHONE);
  });

  it('every narrow max-width block (< 900px, no hover) is exactly PHONE_QUERY', () => {
    for (const b of all) {
      const m = /^@media.*max-width:\s*(\d+)px/.exec(b.prelude);
      if (m && Number(m[1]) < 900 && !b.prelude.includes('hover')) {
        expect(b.prelude).toBe(PHONE);
      }
    }
  });
});
