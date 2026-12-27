import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { withTheme } from '../../src/themes/active-html';

const read = (relativePath: string) => readFileSync(new URL(`../../src/renderer/${relativePath}`, import.meta.url), 'utf8');

const splash = () => withTheme(read('index.html'));

test('index.html takes the splash of the theme', () => {
  assert.match(splash(), /<style>[\s\S]*#splash[\s\S]*<\/style>[\s\S]*<div id="splash"/);
  assert.doesNotMatch(splash(), /<!-- (splash|theme)/);
});

// The splash cannot import anything, so it repeats the logo and the theme's colours.
test('the splash draws the same penguin as the logo', () => {
  const paths = [...read('../themes/pengy-default/visuals/Mark.tsx').matchAll(/^ {2}(?:body|wing|ground|beak): '([^']+)'/gm)].map((match) => match[1]);
  assert.equal(paths.length, 4);
  const html = splash();
  for (const path of paths) {
    assert.ok(html.includes(`d="${path}"`), path);
  }
});

test('the splash wears the colours of the theme', () => {
  const css = read('../themes/pengy-default/tokens.css');
  const html = splash();
  const numbers = (text: string) => text.replace(/\d+\.\d+/g, (number) => String(Number(number)));
  for (const block of [css.slice(css.indexOf(':root {')), css.slice(css.indexOf('\n.dark {'))]) {
    for (const name of ['background', 'foreground', 'primary', 'muted-foreground']) {
      const value = block.match(new RegExp(`--${name}: ([^;]+);`))![1];
      assert.ok(numbers(html).includes(numbers(value)), `${name}: ${value}`);
    }
  }
});
