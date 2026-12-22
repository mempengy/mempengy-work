import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Changed } from '../../src/main/changes';
import { Settings, type Cipher } from '../../src/main/settings';
import { createBuiltinProviders } from '../../src/main/agent/providers/registry';

const cipher: Cipher = { available: () => true, encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString() };
const providersMeta = () => createBuiltinProviders().map((p) => p.meta);
const settings = () => new Settings(mkdtempSync(join(tmpdir(), 'pengy-settings-')), cipher, undefined, providersMeta);

test('a listener hears each change, and stops hearing after it unsubscribes', () => {
  const c = new Changed();
  let n = 0;
  const off = c.on(() => n++);
  c.emit();
  c.emit();
  off();
  c.emit();
  assert.equal(n, 2);
});

test('settings announce the changes an agent cannot see for itself: keys, providers, models', () => {
  const s = settings();
  let n = 0;
  s.changed.on(() => n++);
  s.setKey('anthropic', 'sk-test');
  s.setProviderModels('anthropic', [{ id: 'm' }]);
  s.setOllamaUrl('http://127.0.0.1:1');
  const custom = s.addCustomProvider('Mine', 'https://example.test/v1', 'k');
  s.removeCustomProvider(custom.id);
  s.clearKey('anthropic');
  assert.equal(n, 6);
});

test('settings the agent reads while it is built stay quiet: they are part of its key instead', () => {
  const s = settings();
  let n = 0;
  s.changed.on(() => n++);
  s.update({ permissionMode: 'auto', sandbox: { enabled: false, network: false } });
  s.setInstructions('hello');
  s.setKey('anthropic', 'sk-test');
  s.setProviderModels('anthropic', [{ id: 'm', variants: ['low', 'high'] }]);
  n = 0; // listing models is announced; what follows is not
  s.setVariant('anthropic:m', 'high');
  s.setContextLimit('anthropic:m', 1000);
  assert.equal(n, 0);
});
