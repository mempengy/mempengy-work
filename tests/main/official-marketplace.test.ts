import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginManager } from '../../src/main/plugins';
import type { Net } from '../../src/main/plugins';

/** A repository archive as GitHub serves it, holding only the marketplace file. */
function marketplaceArchive(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-market-'));
  const meta = join(dir, 'repo', '.claude-plugin');
  mkdirSync(meta, { recursive: true });
  writeFileSync(join(meta, 'marketplace.json'), JSON.stringify({ name: 'official', plugins: [] }));
  execFileSync('tar', ['-czf', join(dir, 'repo.tgz'), '-C', dir, 'repo']);

  return join(dir, 'repo.tgz');
}

const archive = marketplaceArchive();
const online: Net = {
  text: async () => '',
  download: async (_url, dest) => copyFileSync(archive, dest)
};
const offline: Net = {
  text: async () => {
    throw new Error('offline');
  },
  download: async () => {
    throw new Error('offline');
  }
};
const folder = () => mkdtempSync(join(tmpdir(), 'pengy-plugins-'));
const sources = (plugins: PluginManager) => plugins.snapshot().marketplaces.map((marketplace) => marketplace.source);

test('a new user gets the official marketplace', async () => {
  const plugins = new PluginManager(folder(), online);
  await plugins.addOfficialMarketplace();
  assert.deepEqual(sources(plugins), ['mempengy/mempengy-official-plugins']);
});

test('a removed official marketplace stays removed', async () => {
  const dir = folder();
  const plugins = new PluginManager(dir, online);
  await plugins.addOfficialMarketplace();
  plugins.removeMarketplace('official');

  const restarted = new PluginManager(dir, online);
  await restarted.addOfficialMarketplace();
  assert.deepEqual(sources(restarted), []);
});

test('adding is tried again after a launch without a connection', async () => {
  const dir = folder();
  await assert.rejects(new PluginManager(dir, offline).addOfficialMarketplace());

  const restarted = new PluginManager(dir, online);
  await restarted.addOfficialMarketplace();
  assert.deepEqual(sources(restarted), ['mempengy/mempengy-official-plugins']);
});
