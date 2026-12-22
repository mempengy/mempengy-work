import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Changed } from '../../src/main/changes';
import { Settings, type Cipher } from '../../src/main/settings';
import { createBuiltinProviders } from '../../src/main/agent/providers/registry';

const cipher: Cipher = {
  available: () => true,
  encrypt: (secret) => Buffer.from(secret).toString('base64'),
  decrypt: (encrypted) => Buffer.from(encrypted, 'base64').toString()
};
const providersMeta = () => createBuiltinProviders().map((provider) => provider.meta);
const settings = () => new Settings(mkdtempSync(join(tmpdir(), 'pengy-settings-')), cipher, undefined, providersMeta);

test('a listener hears each change, and stops hearing after it unsubscribes', () => {
  const changed = new Changed();
  let count = 0;
  const off = changed.on(() => count++);
  changed.emit();
  changed.emit();
  off();
  changed.emit();
  assert.equal(count, 2);
});

test('settings announce the changes an agent cannot see for itself: keys, providers, models', () => {
  const appSettings = settings();
  let count = 0;
  appSettings.changed.on(() => count++);
  appSettings.setKey('anthropic', 'sk-test');
  appSettings.setProviderModels('anthropic', [{ id: 'm' }]);
  appSettings.setOllamaUrl('http://127.0.0.1:1');
  const custom = appSettings.addCustomProvider('Mine', 'https://example.test/v1', 'k');
  appSettings.removeCustomProvider(custom.id);
  appSettings.clearKey('anthropic');
  assert.equal(count, 6);
});

test('settings the agent reads while it is built stay quiet: they are part of its key instead', () => {
  const appSettings = settings();
  let count = 0;
  appSettings.changed.on(() => count++);
  appSettings.update({ permissionMode: 'auto', sandbox: { enabled: false, network: false } });
  appSettings.setInstructions('hello');
  appSettings.setKey('anthropic', 'sk-test');
  appSettings.setProviderModels('anthropic', [{ id: 'm', variants: ['low', 'high'] }]);
  count = 0; // listing models is announced; what follows is not
  appSettings.setVariant('anthropic:m', 'high');
  appSettings.setContextLimit('anthropic:m', 1000);
  assert.equal(count, 0);
});
