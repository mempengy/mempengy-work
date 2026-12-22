// Run: npx tsx scripts/test-phase1.ts
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings, type Cipher } from '../src/main/settings';
import { ThreadStore } from '../src/main/db';
import { ProviderRegistry, createBuiltinProviders } from '../src/main/agent/providers';

const rot: Cipher = {
  available: () => true,
  encrypt: (s) => Buffer.from([...s].reverse().join('')).toString('base64'),
  decrypt: (b) => [...Buffer.from(b, 'base64').toString()].reverse().join('')
};
const ok = (n: string) => console.log('PASS', n);
const dir = mkdtempSync(join(tmpdir(), 'pengy-p1-'));
const meta = () => createBuiltinProviders().map((p) => p.meta);

// --- settings & secrets ---
let s = new Settings(dir, rot, undefined, meta);
assert.equal(s.public().activeModel, '');
assert.equal(s.public().models.length, 0);
ok('defaults: no models until a provider is connected');
s.setKey('anthropic', '  sk-ant-SECRET123  ');
assert.equal(s.getKey('anthropic'), 'sk-ant-SECRET123');
ok('key round-trips (trimmed)');
assert.equal(s.public().keys.anthropic, true);
assert.ok(!JSON.stringify(s.public()).includes('SECRET123'));
ok('public settings never contain the key');
s.update({});
const onDisk = readFileSync(join(dir, 'secrets.json'), 'utf8') + readFileSync(join(dir, 'settings.json'), 'utf8');
assert.ok(!onDisk.includes('SECRET123'));
ok('key not in plaintext on disk');
assert.equal(statSync(join(dir, 'secrets.json')).mode & 0o777, 0o600);
ok('secrets file is 0600');
s = new Settings(dir, rot, undefined, meta);
assert.equal(s.getKey('anthropic'), 'sk-ant-SECRET123');
ok('persists across restart');
assert.throws(() => new Settings(mkdtempSync(join(tmpdir(), 'x-')), { ...rot, available: () => false }).setKey('openai', 'k'), /Secure storage/);
ok('refuses plaintext fallback');
s.clearKey('anthropic');
assert.equal(s.getKey('anthropic'), undefined);
ok('clear key');
s.setKey('google', 'k-test');
s.setProviderModels('google', [{ id: 'm1' }, { id: 'm1' }, { id: ' ' }]);
assert.equal(s.public().models.length, 1);
ok('models deduped, blanks dropped');
s.setWorkspace('/a');
s.setWorkspace('/b');
s.setWorkspace('/a');
assert.deepEqual(s.public().recents, ['/a', '/b']);
assert.equal(s.workspace, '/a');
ok('workspace recents MRU');

// --- model resolution ---
const registry = new ProviderRegistry(s);
await assert.rejects(registry.resolveModel('openai:foo'), /No API key saved for openai/);
ok('missing key gives actionable error');
await assert.rejects(registry.resolveModel('nope:foo'), /Unknown provider/);
ok('unknown provider rejected');
s.setKey('anthropic', 'sk-ant-x');
const m = await registry.resolveModel('anthropic:claude-sonnet-5-5');
assert.ok(m && typeof (m as any).invoke === 'function');
ok('anthropic model constructed');
const om = await registry.resolveModel('ollama:llama3');
assert.ok(om);
ok('ollama needs no key');

// --- thread store ---
const db = new ThreadStore(join(dir, 't.db'));
const t = db.create('/a', 'anthropic:x');
assert.equal(db.list().length, 1);
db.appendUser(t.id, 'Research competitor pricing for me please and write a long brief about it, thanks a lot');
assert.equal(db.list()[0].title.length, 48);
ok('first message titles thread (48 chars)');
db.appendEvent(t.id, { type: 'token', ns: [], text: 'Hel' });
db.appendEvent(t.id, { type: 'token', ns: [], text: 'lo' });
db.appendEvent(t.id, { type: 'tool_start', ns: [], call: { id: 'c', name: 'ls', args: {} } });
db.appendEvent(t.id, { type: 'token', ns: [], text: 'Done' });
const items = db.load(t.id);
assert.deepEqual(
  items.map((i) => (i.kind === 'user' ? 'user' : i.event.type)),
  ['user', 'token', 'tool_start', 'token']
);
assert.equal((items[1] as any).event.text, 'Hello');
ok('tokens coalesced, order preserved');
const t2 = db.create(null, 'm');
db.appendUser(t2.id, 'later');
assert.equal(db.list()[0].id, t2.id);
ok('list ordered by recent activity');
db.delete(t.id);
assert.equal(db.load(t.id).length, 0);
assert.equal(db.list().length, 1);
ok('delete cascades');
db.close();
const db2 = new ThreadStore(join(dir, 't.db'));
assert.equal(db2.list().length, 1);
db2.close();
ok('threads survive restart');
console.log('\nALL PASSED');
