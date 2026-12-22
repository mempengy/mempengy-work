import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { theme } from '../../src/themes/active';

// The packaging config cannot import the theme, so it repeats the name and the icon.
test("electron-builder.yml carries the theme's name and icon", () => {
  const yml = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8');
  assert.equal(/^productName: (.+)$/m.exec(yml)?.[1], theme.brand.appName);
  const icons = [...yml.matchAll(/^  icon: (.+)$/gm)].map((match) => match[1]);
  assert.equal(icons.length, 3);
  for (const icon of icons) {
    assert.equal(icon, `src/themes/${theme.id}/assets/icon.png`);
    assert.ok(existsSync(new URL(`../../${icon}`, import.meta.url)));
  }
});
