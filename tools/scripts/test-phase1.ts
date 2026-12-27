// Run: npx tsx tools/scripts/test-phase1.ts
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings, type Cipher } from '@mempengy/core/settings';
import { openStores } from '../../tests/support/stores';
import { ProviderRegistry, createBuiltinProviders } from '@mempengy/core/agent/providers';

const rot: Cipher = {
  available: () => true,
  encrypt: (plain) => Buffer.from([...plain].reverse().join('')).toString('base64'),
  decrypt: (encoded) => [...Buffer.from(encoded, 'base64').toString()].reverse().join('')
};
const ok = (label: string) => console.log('PASS', label);
const dir = mkdtempSync(join(tmpdir(), 'pengy-p1-'));
const meta = () => createBuiltinProviders().map((provider) => provider.meta);

// --- settings & secrets ---
let settings = new Settings(dir, rot, undefined, meta);
assert.equal(settings.public().activeModel, '');
assert.equal(settings.public().models.length, 0);
ok('defaults: no models until a provider is connected');
settings.setKey('anthropic', '  sk-ant-SECRET123  ');
assert.equal(settings.getKey('anthropic'), 'sk-ant-SECRET123');
ok('key round-trips (trimmed)');
assert.equal(settings.public().keys.anthropic, true);
assert.ok(!JSON.stringify(settings.public()).includes('SECRET123'));
ok('public settings never contain the key');
settings.update({});
const onDisk = readFileSync(join(dir, 'secrets.json'), 'utf8') + readFileSync(join(dir, 'settings.json'), 'utf8');
assert.ok(!onDisk.includes('SECRET123'));
ok('key not in plaintext on disk');
assert.equal(statSync(join(dir, 'secrets.json')).mode & 0o777, 0o600);
ok('secrets file is 0600');
settings = new Settings(dir, rot, undefined, meta);
assert.equal(settings.getKey('anthropic'), 'sk-ant-SECRET123');
ok('persists across restart');
assert.throws(() => new Settings(mkdtempSync(join(tmpdir(), 'x-')), { ...rot, available: () => false }).setKey('openai', 'k'), /Secure storage/);
ok('refuses plaintext fallback');
settings.clearKey('anthropic');
assert.equal(settings.getKey('anthropic'), undefined);
ok('clear key');
settings.setKey('google', 'k-test');
settings.setProviderModels('google', [{ id: 'm1' }, { id: 'm1' }, { id: ' ' }]);
assert.equal(settings.public().models.length, 1);
ok('models deduped, blanks dropped');
settings.setWorkspace('/a');
settings.setWorkspace('/b');
settings.setWorkspace('/a');
assert.deepEqual(settings.public().recents, ['/a', '/b']);
assert.equal(settings.workspace, '/a');
ok('workspace recents MRU');

// --- model resolution ---
const registry = new ProviderRegistry(settings);
await assert.rejects(registry.resolveModel('openai:foo'), /No API key saved for openai/);
ok('missing key gives actionable error');
await assert.rejects(registry.resolveModel('nope:foo'), /Unknown provider/);
ok('unknown provider rejected');
settings.setKey('anthropic', 'sk-ant-x');
const model = await registry.resolveModel('anthropic:claude-sonnet-5-5');
assert.ok(model && typeof model.invoke === 'function');
ok('anthropic model constructed');
const om = await registry.resolveModel('ollama:llama3');
assert.ok(om);
ok('ollama needs no key');

// --- thread store ---
const { db, threads, transcripts } = openStores(join(dir, 't.db'));
const thread = await threads.create('/a', 'anthropic:x');
assert.equal((await threads.list()).length, 1);
await transcripts.appendUser(thread.id, 'Research competitor pricing for me please and write a long brief about it, thanks a lot');
assert.equal((await threads.list())[0].title.length, 48);
ok('first message titles thread (48 chars)');
await transcripts.appendEvent(thread.id, { type: 'token', ns: [], text: 'Hel' });
await transcripts.appendEvent(thread.id, { type: 'token', ns: [], text: 'lo' });
await transcripts.appendEvent(thread.id, { type: 'tool_start', ns: [], call: { id: 'c', name: 'ls', args: {} } });
await transcripts.appendEvent(thread.id, { type: 'token', ns: [], text: 'Done' });
const items = await transcripts.load(thread.id);
assert.deepEqual(
  items.map((i) => (i.kind === 'user' ? 'user' : i.event.type)),
  ['user', 'token', 'tool_start', 'token']
);
assert.equal((items[1] as { event: { text: string } }).event.text, 'Hello');
ok('tokens coalesced, order preserved');
const t2 = await threads.create(null, 'm');
await transcripts.appendUser(t2.id, 'later');
assert.equal((await threads.list())[0].id, t2.id);
ok('list ordered by recent activity');
await threads.delete(thread.id);
assert.equal((await transcripts.load(thread.id)).length, 0);
assert.equal((await threads.list()).length, 1);
ok('delete cascades');
db.close();
const reopened = openStores(join(dir, 't.db'));
assert.equal((await reopened.threads.list()).length, 1);
reopened.db.close();
ok('threads survive restart');
console.log('\nALL PASSED');
