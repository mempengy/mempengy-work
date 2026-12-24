// What the settings files keep and what the window is shown of them.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Settings } from '../../src/main/settings';
import type { ProviderMeta } from '../../src/shared/ipc';

const cipher = {
  available: () => true,
  encrypt: (plainText: string) => Buffer.from(plainText).toString('base64'),
  decrypt: (encrypted: string) => Buffer.from(encrypted, 'base64').toString()
};
const acme = { id: 'acme', name: 'Acme', auth: [{ kind: 'apiKey' }] } as unknown as ProviderMeta;

function openSettings(stored: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-settings-'));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(stored));
  const settings = new Settings(dir, cipher, undefined, () => [acme]);
  const read = (name: string) => readFileSync(join(dir, name), 'utf8');

  return { dir, settings, read };
}

test('a field the app does not know stays in the file and is not shown to the window', () => {
  const { settings, read } = openSettings({ fromNewerVersion: 'keep me' });
  const shown = settings.setInstructions('Be brief.');
  assert.equal(JSON.parse(read('settings.json')).fromNewerVersion, 'keep me');
  assert.equal('fromNewerVersion' in shown, false);
  assert.equal('disabledSkills' in shown, false);
});

test('no key or token reaches the window or the settings file', () => {
  const { dir, settings, read } = openSettings();
  settings.setKey('acme', 'secret-key');
  settings.setSearchKey('brave', 'secret-search');
  settings.addCustomProvider('Local', 'http://localhost:1234/', 'secret-custom');
  settings.setCredential('acme', { kind: 'oauth', accessToken: 'secret-token', refreshToken: 'secret-refresh', account: 'sam' });
  const shown = settings.public();
  assert.deepEqual(shown.authStatus.acme, { connected: true, method: 'oauth', account: 'sam' });
  assert.equal(shown.search.keys.brave, true);
  assert.doesNotMatch(JSON.stringify(shown) + read('settings.json') + read('secrets.json'), /secret-/);
  assert.equal(statSync(join(dir, 'secrets.json')).mode & 0o777, 0o600);
});

test('a provider that cannot be added leaves nothing behind', () => {
  const { settings, read } = openSettings();
  const before = read('settings.json');
  assert.throws(() => settings.addCustomProvider('Local', 'http://localhost:1234', '  '));
  assert.throws(() => settings.addCustomProvider('Local', 'localhost', 'key'));
  assert.deepEqual(settings.customProviders, []);
  assert.equal(read('settings.json'), before);
});

test("disconnecting a provider takes its models, and the chat's choice of them, along", () => {
  const { settings } = openSettings();
  settings.setKey('acme', 'key');
  settings.setProviderModels('acme', [{ id: 'big', variants: ['high'] }]);
  settings.selectModelVariant('acme:big', 'high');
  assert.equal(settings.variantOf('acme:big'), 'high');
  let changes = 0;
  settings.changed.on(() => changes++);
  const shown = settings.clearKey('acme');
  assert.equal(changes, 1);
  assert.deepEqual([shown.models, shown.activeModel, shown.activeVariants], [[], '', {}]);
});

test('a huddle limit out of range is not kept, and one in the file reads as the default', () => {
  const { settings } = openSettings({ huddleThreadLimit: 500, huddleDepthLimit: 0 });
  assert.deepEqual([settings.huddleThreadLimit, settings.huddleDepthLimit], [4, 6]);
  settings.update({ huddleThreadLimit: 8, huddleDepthLimit: 15 });
  settings.update({ huddleThreadLimit: 1, huddleDepthLimit: 2.5 });
  const shown = settings.public();
  assert.deepEqual([shown.huddleThreadLimit, shown.huddleDepthLimit], [8, 15]);
});
