import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('uses the cinema auditorium in Classic and its preview, not Videoclub', () => {
  const css = readFileSync(new URL('../src/themes.css', import.meta.url), 'utf8');
  expect(css).toContain("--classic-art: url('./assets/themes/default.png')");
  expect(css).toContain('--backdrop-image: var(--classic-art)');
  expect(css).toMatch(/\.tcard__mini--classic\s*\{[^}]*var\(--classic-art\)/);
  expect(css).toContain("--backdrop-image: url('./assets/themes/videoclub.jpg')");
});
