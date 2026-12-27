import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

import { theme } from '@mempengy/themes/active';
import { electronBuilderPath, fromRoot, readRepoFile, themeFolder } from '../support/repo-paths';

// The packaging config cannot import the theme, so it repeats the name and the icon.
test("electron-builder.yml carries the theme's name and icon", () => {
  const yml = readRepoFile(electronBuilderPath());
  assert.equal(/^productName: (.+)$/m.exec(yml)?.[1], theme.brand.appName);
  const icons = [...yml.matchAll(/^  icon: (.+)$/gm)].map((match) => match[1]);
  assert.equal(icons.length, 3);
  for (const icon of icons) {
    assert.equal(icon, `${themeFolder(theme.id)}/assets/icon.png`);
    assert.ok(existsSync(fromRoot(icon)));
  }
});
