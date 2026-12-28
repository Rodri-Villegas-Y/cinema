import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const styles = readFileSync(
  new URL('../src/styles.css', import.meta.url),
  'utf8',
);
const vhs = readFileSync(new URL('../src/vhs.css', import.meta.url), 'utf8');
const cinemaRow = readFileSync(
  new URL('../src/components/CinemaRow.tsx', import.meta.url),
  'utf8',
);
const vhsShelf = readFileSync(
  new URL('../src/components/VhsShelf.tsx', import.meta.url),
  'utf8',
);

/** Body of the top-level rule whose selector list matches `selectors`. */
function rule(css: string, selectors: string[]): string {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const wanted = selectors.join(', ');
  for (const m of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const prelude = m[1].split(',').map((s) => s.trim()).join(', ');
    if (prelude === wanted) return m[2].trim();
  }
  throw new Error(`rule not found: ${wanted}`);
}

/** A `padding` shorthand value converted to rem/side. */
function paddingBlockOf(body: string): { top: number; bottom: number } {
  const shorthand = body.match(/padding:\s*([^;]+)/)?.[1].split(/\s+/);
  if (!shorthand) throw new Error('no padding shorthand');
  const toRem = (value: string): number => {
    const n = Number.parseFloat(value);
    return value.endsWith('rem') ? n : n / 16;
  };
  const top = toRem(shorthand[0]);
  const bottom = toRem(shorthand[2] ?? shorthand[0]);
  return { top, bottom };
}

describe('library cards hover like Dashboard/Browse cards (S1)', () => {
  it('lifts the whole card, draws the focus border and gives the poster the same shadow', () => {
    const hover = rule(styles, [
      '.libcard:hover',
      '.libcard:focus-within',
    ]);
    expect(hover).toContain('transform: translateY(-4px) scale(1.03)');
    expect(hover).toContain('outline: 3px solid var(--focus)');
    expect(hover).toContain('outline-offset: 2px');

    const poster = rule(styles, [
      '.libcard:hover .libcard__poster',
      '.libcard:focus-within .libcard__poster',
    ]);
    expect(poster).toContain('box-shadow: 0 22px 44px rgba(0, 0, 0, 0.7)');

    const card = rule(styles, ['.card:hover', '.card:focus-visible']);
    expect(hover).toContain('translateY(-4px) scale(1.03)');
    expect(card).toContain('translateY(-4px) scale(1.03)');
  });

  it('animates the lift and no longer marks only the poster frame', () => {
    const base = rule(styles, ['.libcard']);
    expect(base).toMatch(/transition:[^;]*transform/);
    expect(styles).not.toContain('.libcard__poster:hover');
  });
});

describe('Dashboard rows keep room for the hovered card (S2)', () => {
  it('pads the track past the lift, scale and outline so the glow is not clipped', () => {
    const track = rule(styles, ['.row__track']);
    expect(track).toContain('overflow-y: hidden');
    const { top, bottom } = paddingBlockOf(track);
    // lift 4px + scale 1.03 (~3px) + outline 3px + offset 2px = ~12px above.
    expect(top).toBeGreaterThanOrEqual(0.75);
    // the poster shadow reaches ~44px below the card.
    expect(bottom).toBeGreaterThanOrEqual(1.6);
  });
});

describe('Library shelf arrows follow the Dashboard arrows (S3)', () => {
  it('hides a disabled arrow instead of dimming it', () => {
    const disabled = rule(styles, ['.scroll-arrow:disabled']);
    expect(disabled).toContain('opacity: 0');
    expect(disabled).toContain('pointer-events: none');
    expect(vhs).not.toContain('opacity: 0.3');
  });

  it('uses the shared arrow look instead of a ghost button', () => {
    expect(vhsShelf).not.toContain('btn btn--ghost vhs-shelf__arrow');
    expect(vhsShelf).toContain('scroll-arrow vhs-shelf__arrow');
    expect(cinemaRow).toContain('scroll-arrow row__arrow');
  });

  it('draws a real chevron icon instead of the thin angle glyphs', () => {
    for (const source of [cinemaRow, vhsShelf]) {
      expect(source).not.toContain('>\n          ‹');
      expect(source).not.toContain('>\n          ›');
      expect(source).toMatch(/<svg[\s\S]*?scroll-arrow__icon/);
    }
  });
});
