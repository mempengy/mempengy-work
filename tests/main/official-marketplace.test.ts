import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginManager } from '../../src/main/plugins';
import type { Net } from '../../src/main/plugins';

/** A repository archive as GitHub serves it, holding only the marketplace file. */
function marketplaceArchive(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-market-'));
  const meta = join(dir, 'repo', '.claude-plugin');
  mkdirSync(meta, { recursive: true });
  writeFileSync(join(meta, 'marketplace.json'), JSON.stringify({ name, plugins: [] }));
  execFileSync('tar', ['-czf', join(dir, 'repo.tgz'), '-C', dir, 'repo']);

  return join(dir, 'repo.tgz');
}

const archives: Record<string, string> = {
  'mempengy/mempengy-official-plugins': marketplaceArchive('official'),
  'mempengy/coding-skills': marketplaceArchive('coding-skills')
};
const netFor = (available: string[]): Net => ({
  text: async () => '',
  download: async (url, dest) => {
    const repo = available.find((candidate) => url.includes(candidate));
    if (!repo) {
      throw new Error(`offline: ${url}`);
    }

    copyFileSync(archives[repo], dest);
  }
});
const online = netFor(Object.keys(archives));
const offline = netFor([]);
const folder = () => mkdtempSync(join(tmpdir(), 'pengy-plugins-'));
const sources = (plugins: PluginManager) => plugins.snapshot().marketplaces.map((marketplace) => marketplace.source);

test('a new user gets the built-in marketplaces', async () => {
  const plugins = new PluginManager(folder(), online);
  await plugins.addBuiltinMarketplaces();
  assert.deepEqual(sources(plugins), ['mempengy/mempengy-official-plugins', 'mempengy/coding-skills']);
});

test('a removed built-in marketplace stays removed', async () => {
  const dir = folder();
  const plugins = new PluginManager(dir, online);
  await plugins.addBuiltinMarketplaces();
  plugins.removeMarketplace('official');

  const restarted = new PluginManager(dir, online);
  await restarted.addBuiltinMarketplaces();
  assert.deepEqual(sources(restarted), ['mempengy/coding-skills']);
});

test('adding is tried again after a launch without a connection', async () => {
  const dir = folder();
  await assert.rejects(new PluginManager(dir, offline).addBuiltinMarketplaces());

  const restarted = new PluginManager(dir, online);
  await restarted.addBuiltinMarketplaces();
  assert.deepEqual(sources(restarted), ['mempengy/mempengy-official-plugins', 'mempengy/coding-skills']);
});

test('an existing user who removed the official marketplace still gets coding-skills', async () => {
  const dir = folder();
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ marketplaces: [], installed: [], hasAddedOfficial: true }));

  const plugins = new PluginManager(dir, online);
  await plugins.addBuiltinMarketplaces();
  assert.deepEqual(sources(plugins), ['mempengy/coding-skills']);
});

test('a partial failure still adds the other built-in marketplace and retries the failed one', async () => {
  const dir = folder();
  const partial = netFor(['mempengy/mempengy-official-plugins']);
  await assert.rejects(new PluginManager(dir, partial).addBuiltinMarketplaces());

  const first = new PluginManager(dir, partial);
  assert.deepEqual(sources(first), ['mempengy/mempengy-official-plugins']);
  first.removeMarketplace('official');

  const restarted = new PluginManager(dir, online);
  await restarted.addBuiltinMarketplaces();
  assert.deepEqual(sources(restarted), ['mempengy/coding-skills']);
});

test('the Plugins page shares the startup download and hears when its cached catalog changes', async () => {
  const plugins = new PluginManager(folder(), online);
  let updates = 0;
  plugins.marketplacesAdded.on(() => updates++);
  const started = plugins.prepareMarketplaces();
  assert.equal(plugins.prepareMarketplaces(), started);
  await started;
  assert.equal(updates, 1);
  assert.equal(sources(plugins).length, 2);
  assert.equal(plugins.prepareMarketplaces(), started);
});
