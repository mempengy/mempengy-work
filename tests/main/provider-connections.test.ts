import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBuiltinProviders, ProviderError } from '../../src/main/agent/providers';
import { ProviderConnections } from '../../src/main/provider-connections';
import { Settings } from '../../src/main/settings';

const cipher = { available: () => true, encrypt: (s: string) => s, decrypt: (s: string) => s };

function connections(listModels: () => Promise<{ id: string }[]>) {
  const settings = new Settings(mkdtempSync(join(tmpdir(), 'pengy-connect-')), cipher, undefined, () => createBuiltinProviders().map((p) => p.meta));
  const asked: string[] = [];
  const registry = {
    listModels,
    clearUsageCache: () => undefined,
    getUsageLimits: async (p: string) => {
      asked.push(p);

      return null;
    }
  };

  return { settings, asked, on: new ProviderConnections(settings, registry, { cancel: () => undefined }) };
}

test('an accepted key is saved with the models it opens', async () => {
  const c = connections(async () => [{ id: 'gpt-5' }]);
  const r = await c.on.connect('openai', ' sk-1 ');
  assert.equal(r.warning, undefined);
  assert.equal(r.settings.keys.openai, true);
  assert.equal(r.settings.activeModel, 'openai:gpt-5');
  assert.deepEqual(c.asked, ['openai']);
});

test('a rejected key is an error and nothing is saved', async () => {
  const c = connections(async () => {
    throw new ProviderError('no', 401);
  });
  await assert.rejects(c.on.connect('openai', 'sk-bad'));
  assert.equal(c.settings.public().keys.openai, false);
});

test('a key saved without its models is a success that carries a warning', async () => {
  const c = connections(async () => {
    throw new Error('offline');
  });
  const r = await c.on.connect('openai', 'sk-1');
  assert.equal(r.settings.keys.openai, true);
  assert.match(r.warning ?? '', /offline/);
  assert.deepEqual(c.asked, []);
});

test('a custom provider saved without its models carries a warning, and a wrong address is an error', async () => {
  const c = connections(async () => {
    throw new Error('offline');
  });
  const r = await c.on.addCustom('Mine', 'https://example.test/v1', 'k');
  assert.equal(r.settings.customProviders.length, 1);
  assert.match(r.warning ?? '', /offline/);
  await assert.rejects(c.on.addCustom('Other', 'not a url', 'k'));
  assert.equal(c.settings.public().customProviders.length, 1);
});

test('an Ollama that does not answer leaves the settings alone', async () => {
  const c = connections(async () => {
    throw new Error('refused');
  });
  const before = c.settings.public().ollamaUrl;
  await assert.rejects(c.on.connectOllama('http://nowhere.test:1'));
  assert.equal(c.settings.public().ollamaUrl, before);
});
