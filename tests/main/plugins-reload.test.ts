import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PluginManager } from '@mempengy/core/plugins';

test('plugins read their state file again when another server changed it, and tell what is built from them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugins-reload-'));
  const manager = new PluginManager(dir);
  let rebuilds = 0;
  manager.changed.on(() => rebuilds++);
  assert.equal(manager.snapshot().marketplaces.length, 0);

  writeFileSync(
    join(dir, 'state.json'),
    JSON.stringify({
      marketplaces: [{ name: 'shared', source: { type: 'url', url: 'https://example.invalid/m.json' }, addedAt: 1, updatedAt: 1 }],
      installed: []
    })
  );
  manager.reload();

  assert.deepEqual(
    manager.snapshot().marketplaces.map((marketplace) => marketplace.name),
    ['shared']
  );
  assert.equal(rebuilds, 1);
});
