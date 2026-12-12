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
