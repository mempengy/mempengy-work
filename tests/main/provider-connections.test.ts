import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBuiltinProviders, ProviderError } from '../../src/main/agent/providers';
import { ProviderConnections } from '../../src/main/provider-connections';
import { Settings } from '../../src/main/settings';

const cipher = { available: () => true, encrypt: (secret: string) => secret, decrypt: (providerId: string) => providerId };

function connections(listModels: () => Promise<{ id: string }[]>) {
  const settings = new Settings(mkdtempSync(join(tmpdir(), 'pengy-connect-')), cipher, undefined, () =>
    createBuiltinProviders().map((provider) => provider.meta)
  );
  const asked: string[] = [];
  let isSignOutConfirmed = true;
  const registry = {
    listModels,
    clearUsageCache: () => undefined,
    signOut: async () => isSignOutConfirmed,
    getUsageLimits: async (providerId: string) => {
      asked.push(providerId);

      return null;
    }
  };

  return {
    settings,
    asked,
    refuseSignOut: () => {
      isSignOutConfirmed = false;
    },
    on: new ProviderConnections(settings, registry, { cancel: () => undefined })
  };
}

test('an accepted key is saved with the models it opens', async () => {
  const fixture = connections(async () => [{ id: 'gpt-5' }]);
  const result = await fixture.on.connect('openai', ' sk-1 ');
  assert.equal(result.warning, undefined);
  assert.equal(result.settings.keys.openai, true);
  assert.equal(result.settings.activeModel, 'openai:gpt-5');
  assert.deepEqual(fixture.asked, ['openai']);
});

test('a rejected key is an error and nothing is saved', async () => {
  const fixture = connections(async () => {
    throw new ProviderError('no', 401);
  });
  await assert.rejects(fixture.on.connect('openai', 'sk-bad'));
  assert.equal(fixture.settings.public().keys.openai, false);
});

test('a key saved without its models is a success that carries a warning', async () => {
  const fixture = connections(async () => {
    throw new Error('offline');
  });
  const result = await fixture.on.connect('openai', 'sk-1');
  assert.equal(result.settings.keys.openai, true);
  assert.match(result.warning ?? '', /offline/);
  assert.deepEqual(fixture.asked, []);
});

test('a custom provider saved without its models carries a warning, and a wrong address is an error', async () => {
  const fixture = connections(async () => {
    throw new Error('offline');
  });
  const result = await fixture.on.addCustom('Mine', 'https://example.test/v1', 'k');
  assert.equal(result.settings.customProviders.length, 1);
  assert.match(result.warning ?? '', /offline/);
  await assert.rejects(fixture.on.addCustom('Other', 'not a url', 'k'));
  assert.equal(fixture.settings.public().customProviders.length, 1);
});

test('an Ollama that does not answer leaves the settings alone', async () => {
  const fixture = connections(async () => {
    throw new Error('refused');
  });
  const before = fixture.settings.public().ollamaUrl;
  await assert.rejects(fixture.on.connectOllama('http://nowhere.test:1'));
  assert.equal(fixture.settings.public().ollamaUrl, before);
});

test('disconnecting warns when the provider could not confirm the sign-out, and still drops the key', async () => {
  const fixture = connections(async () => [{ id: 'gpt-5' }]);
  await fixture.on.connect('openai', 'sk-1');
  fixture.refuseSignOut();
  const result = await fixture.on.disconnect('openai');
  assert.equal(result.settings.keys.openai, false);
  assert.ok(result.warning);
});
