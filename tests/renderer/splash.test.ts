import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { withTheme } from '../../src/themes/active-html';

const read = (p: string) => readFileSync(new URL(`../../src/renderer/${p}`, import.meta.url), 'utf8');

const splash = () => withTheme(read('index.html'));

test('index.html takes the splash of the theme', () => {
  assert.match(splash(), /<style>[\s\S]*#splash[\s\S]*<\/style>[\s\S]*<div id="splash"/);
  assert.doesNotMatch(splash(), /<!-- (splash|theme)/);
});

// The splash cannot import anything, so it repeats the logo and the theme's colours.
test('the splash draws the same penguin as the logo', () => {
  const paths = [...read('../themes/pengy-default/visuals/Mark.tsx').matchAll(/^ {2}(?:body|wing|ground|beak): '([^']+)'/gm)].map((m) => m[1]);
  assert.equal(paths.length, 4);
  const html = splash();
  for (const d of paths) {
    assert.ok(html.includes(`d="${d}"`), d);
  }
});

test('the splash wears the colours of the theme', () => {
  const css = read('../themes/pengy-default/tokens.css');
  const html = splash();
  const numbers = (s: string) => s.replace(/\d+\.\d+/g, (n) => String(Number(n)));
  for (const block of [css.slice(css.indexOf(':root {')), css.slice(css.indexOf('\n.dark {'))]) {
    for (const name of ['background', 'foreground', 'primary', 'muted-foreground']) {
      const value = block.match(new RegExp(`--${name}: ([^;]+);`))![1];
      assert.ok(numbers(html).includes(numbers(value)), `${name}: ${value}`);
    }
  }
});
