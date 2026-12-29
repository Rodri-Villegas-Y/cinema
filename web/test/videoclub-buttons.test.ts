import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// S14: one Videoclub look for every standard `.btn`, matching the movie detail.

interface Rule {
  selectors: string[];
  body: Record<string, string>;
}

function rules(file: string): Rule[] {
  const css = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1].split(',').map((s) => s.trim()),
    body: Object.fromEntries(
      m[2]
        .split(';')
        .filter((d) => d.includes(':'))
        .map((d) => {
          const at = d.indexOf(':');
          return [d.slice(0, at).trim(), d.slice(at + 1).trim()];
        }),
    ),
  }));
}

const themes = rules('themes.css');
const detail = rules('detail.css');

/** Every declaration written for exactly this selector, later ones winning. */
const declared = (list: Rule[], selector: string) =>
  Object.assign(
    {},
    ...list.filter((r) => r.selectors.includes(selector)).map((r) => r.body),
  ) as Record<string, string>;

const VC = "[data-theme='videoclub']";

describe('Videoclub standard buttons (S14)', () => {
  const base = declared(themes, `${VC} .btn`);

  it('has the Detail shape and typography', () => {
    expect(base).toMatchObject({
      border: '2px solid var(--btn-line)',
      'border-radius': '10px',
      'font-family': 'var(--font-display)',
      'font-size': '16px',
      'text-transform': 'uppercase',
      'box-shadow': 'var(--btn-shadow)',
      cursor: 'pointer',
    });
  });

  it('is dark plum with a cream edge unless primary', () => {
    expect(base).toMatchObject({
      '--btn-bg': '#130c22',
      '--btn-text': '#fbf3e4',
      '--btn-line': '#fbf3e4',
      background: 'var(--btn-bg)',
      color: 'var(--btn-text)',
    });
    // A dark outer ring keeps the cream edge visible on paper panels.
    expect(base['--btn-shadow']).toBe('0 0 0 1px #0b0716, 3px 3px 0 1px #0b0716');
    // No second ghost override to drift from the base.
    expect(declared(themes, `${VC} .btn--ghost`)).toEqual({});
  });

  it('is red with a dark edge when primary', () => {
    expect(declared(themes, `${VC} .btn--primary`)).toEqual({
      '--btn-bg': 'var(--accent)',
      '--btn-text': '#fff',
      '--btn-line': '#0b0716',
      '--btn-shadow': '3px 3px 0 #0b0716',
      '--btn-hover-bg': 'var(--accent-hover)',
      '--btn-hover-text': '#fff',
    });
  });

  it('keeps the watched state green', () => {
    expect(
      declared(themes, `${VC} .btn--watched[aria-pressed='true']`),
    ).toMatchObject({ '--btn-bg': '#2f9e5a', '--btn-text': '#fff' });
  });

  it('reacts to hover, focus, press and disabled', () => {
    expect(declared(themes, `${VC} .btn:hover:not(:disabled)`)).toEqual({
      background: 'var(--btn-hover-bg)',
      color: 'var(--btn-hover-text)',
    });
    expect(
      declared(themes, `${VC} .btn:focus-visible:not(:disabled)`),
    ).toMatchObject({
      background: 'var(--btn-hover-bg)',
      'box-shadow': '0 0 0 8px #0b0716',
    });
    expect(
      declared(themes, `${VC} .btn:active:not(:disabled)`),
    ).toMatchObject({ transform: 'translate(2px, 2px)' });
    expect(declared(themes, `${VC} .btn:disabled`)).toEqual({
      cursor: 'not-allowed',
      filter: 'saturate(0.5)',
    });
  });

  it('keeps screen-specific sizes', () => {
    expect(declared(themes, `${VC} .btn--xl`)).toEqual({
      'font-size': '1.0625rem',
    });
    expect(declared(themes, `${VC} .topbar__user .btn`)).toEqual({
      'font-size': '0.9375rem',
    });
    // Compact Library cards resize only; they never change the look.
    for (const rule of themes) {
      if (!rule.selectors.some((s) => /^\.libgrid .*\.btn$/.test(s))) continue;
      for (const property of Object.keys(rule.body)) {
        expect(['min-height', 'padding', 'font-size', 'width']).toContain(
          property,
        );
      }
    }
  });

  it('leaves Detail to the theme and Classic as it was', () => {
    for (const rule of detail) {
      for (const selector of rule.selectors) {
        if (selector.includes('.btn')) expect(selector).not.toContain(VC);
      }
    }
    expect(
      declared(detail, '.detail .detail__actions .btn--ghost'),
    ).toEqual({
      'border-color': 'var(--btn-line, var(--muted))',
      background: 'var(--btn-bg, var(--panel))',
      color: 'var(--btn-text, var(--panel-text))',
    });
    expect(
      declared(detail, '.detail .detail__actions .btn.btn--ghost:hover'),
    ).toEqual({
      background: 'var(--btn-hover-bg, var(--focus))',
      color: 'var(--btn-hover-text, var(--bg))',
    });
    // The tokens exist only under Videoclub, so Classic takes the fallbacks.
    for (const rule of themes) {
      if (!Object.keys(rule.body).some((k) => k.startsWith('--btn-'))) continue;
      for (const selector of rule.selectors) expect(selector).toContain(VC);
    }
  });
});
