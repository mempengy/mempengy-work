import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings, type Cipher } from '@mempengy/core/settings';
import { createBuiltinProviders } from '@mempengy/core/agent/providers/registry';

const cipher: Cipher = {
  available: () => true,
  encrypt: (secret) => Buffer.from(secret).toString('base64'),
  decrypt: (encrypted) => Buffer.from(encrypted, 'base64').toString()
};
const providersMeta = () => createBuiltinProviders().map((provider) => provider.meta);

function settings(dir = mkdtempSync(join(tmpdir(), 'helper-models-'))) {
  const appSettings = new Settings(dir, cipher, undefined, providersMeta);
  appSettings.setKey('ollama', 'x');
  appSettings.setProviderModels('ollama', [{ id: 'big', variants: ['low', 'high'] }, { id: 'small' }]);
  appSettings.update({ activeModel: 'ollama:big' });

  return { s: appSettings, dir };
}

test('helper models start empty, so every helper uses the chat model', () => {
  const { s } = settings();
  assert.deepEqual(s.public().helperModels, { explore: '', research: '', quick: '' });
  assert.equal(s.helperFor('explore'), '');
});

test('each helper role is set on its own; unknown models are ignored and an empty one clears the role', () => {
  const { s } = settings();
  s.update({ helperModels: { explore: 'ollama:small' } });
  assert.equal(s.helperFor('explore'), 'ollama:small');
  assert.equal(s.helperFor('research'), '');
  s.update({ helperModels: { research: 'ollama:nope', quick: 'ollama:small' } });
  assert.equal(s.helperFor('research'), '');
  assert.equal(s.helperFor('quick'), 'ollama:small');
  s.update({ helperModels: { explore: '' } });
  assert.equal(s.helperFor('explore'), '');
  assert.equal(s.helperFor('quick'), 'ollama:small');
});

test('a helper model that disappears falls back to the chat model; the chat model is unchanged by helper choices', () => {
  const { s } = settings();
  s.update({ helperModels: { explore: 'ollama:small' } });
  assert.equal(s.activeModel, 'ollama:big');
  s.setProviderModels('ollama', [{ id: 'big' }]);
  assert.equal(s.helperFor('explore'), '');
});

test('a saved Code model from before is dropped when settings load', () => {
  const { s, dir } = settings();
  s.update({ helperModels: { quick: 'ollama:small' } });
  const file = join(dir, 'settings.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...saved, codeModel: 'ollama:small' }));
  const again = new Settings(dir, cipher, undefined, providersMeta);
  assert.equal((again.public() as unknown as { codeModel?: string }).codeModel, undefined);
  assert.equal(again.helperFor('quick'), 'ollama:small');
});

test('picking a variant changes the chat model only', () => {
  const { s } = settings();
  s.selectModelVariant('ollama:big', 'high');
  assert.equal(s.activeModel, 'ollama:big');
  assert.equal(s.variantOf('ollama:big'), 'high');
});
