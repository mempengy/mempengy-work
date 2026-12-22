import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mainFeatures } from '../../contrib/main';
import { rendererFeatures } from '../../contrib/renderer';
import { manifests } from '../../contrib/shared';
import { createFeatureHost, type HostDeps } from '../../src/main/contrib-host/host';
import { base, profileFor, modelInfo, PROFILES, type ModelProfile } from '../../src/main/agent/profiles';
import { ProviderRegistry, createBuiltinProviders } from '../../src/main/agent/providers';
import { Settings } from '../../src/main/settings';
import { capped, composeHooks } from '../../src/main/run-hooks';
import { TOOL_GROUPS, CONTRIB_GROUPS, GROUP_NAMES, WORK_DEFERRED } from '../../src/main/agent/tool-groups';
import { STANDALONE_TOOLS } from '../../src/shared/transcript';
import { channelOf, mergeUnique, type ContribEvent } from '../../src/shared/contrib';

function fakeDeps() {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-contrib-'));
  const sent: ContribEvent[] = [];
  let invalidated = 0;
  const deps: HostDeps = {
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    chat: (id) => (id === 'c1' || id === 'side' ? { id, mode: 'work', title: id } : undefined),
    resourceIdOf: (id) => (id === 'side' ? 'c1' : id),
    rootOf: () => null,
    invalidateAgents: () => void invalidated++,
    send: (e) => sent.push(e)
  };

  return { dir, deps, sent, invalidated: () => invalidated };
}

const ipcOf = (host: ReturnType<typeof createFeatureHost>) => {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  host.registerIpc((channel, listener) => void handlers.set(channel, listener));

  return (feature: string, method: string, ...args: unknown[]) => handlers.get(channelOf(feature, method))!(null, ...args);
};

type Invokable = { name: string; invoke: (a: object, c: object) => Promise<string> };

test('every manifest has a unique id and names everything after it', () => {
  assert.equal(new Set(manifests.map((m) => m.id)).size, manifests.length);
  for (const m of manifests) {
    assert.match(m.id, /^[a-z][a-z0-9-]*$/);
    for (const name of [...Object.keys(m.tools ?? {}), ...Object.keys(m.toolGroups ?? {})]) {
      assert.ok(name === m.id || name.startsWith(`${m.id}_`), `${m.id}: ${name}`);
    }

    for (const g of Object.values(m.toolGroups ?? {})) {
      for (const t of g.tools) {
        assert.ok(m.tools?.[t], `${m.id}: ${t} is in a group but not in tools`);
      }
    }
  }
});

test('every main feature is listed in contrib/shared, so its tables reach the core', () => {
  for (const f of mainFeatures) {
    assert.ok(manifests.includes(f.manifest), f.manifest.id);
  }
});

test("a feature's groups are optional and leave the standard lists alone", () => {
  for (const name of CONTRIB_GROUPS) {
    assert.ok(TOOL_GROUPS[name].optional);
    assert.ok(!GROUP_NAMES.includes(name) && !WORK_DEFERRED.includes(name));
  }
});

test('the scratchpad: off until switched on, then tools, notes, events and cleanup', async () => {
  const f = fakeDeps();
  const host = createFeatureHost(
    mainFeatures.filter((m) => m.manifest.id === 'scratchpad'),
    f.deps
  );
  const call = ipcOf(host);
  const hooks = composeHooks(host.hooks);

  assert.deepEqual(host.tools(), []);
  call('scratchpad', 'write', 'c1', 'ship on Friday');
  assert.deepEqual(hooks.notes!('c1'), []);

  call('scratchpad', 'setEnabled', true);
  assert.equal(f.invalidated(), 1);
  assert.equal(hooks.notes!('side').length, 0, 'a chat that shares the note is not told');
  assert.equal(hooks.notes!('c1').length, 1);
  assert.equal(hooks.notes!('c1').length, 0, 'told once');

  const tools = host.tools() as unknown as Invokable[];
  const run = (name: string, args: object) => tools.find((t) => t.name === name)!.invoke(args, { configurable: { thread_id: 'side' } });
  assert.deepEqual(tools.map((t) => t.name).sort(), Object.keys(manifests.find((m) => m.id === 'scratchpad')!.tools!).sort());
  assert.equal(await run('scratchpad_read', {}), 'ship on Friday');
  await run('scratchpad_write', { text: 'shipped' });
  assert.deepEqual(f.sent, [{ feature: 'scratchpad', name: 'changed', payload: { threadId: 'c1', text: 'shipped' } }]);
  assert.equal(call('scratchpad', 'read', 'c1'), 'shipped');
  assert.equal(readFileSync(join(f.dir, 'config', 'scratchpad.json'), 'utf8').includes('true'), true);

  assert.throws(() => call('scratchpad', 'read', '../../secrets'), /No such chat/);
  await host.threadForked('c1', 'fork');
  assert.equal(readFileSync(join(f.dir, 'data', 'scratchpad', 'fork.json'), 'utf8').includes('shipped'), true);
  await host.threadDeleted('c1');
  assert.equal(existsSync(join(f.dir, 'data', 'scratchpad', 'c1.json')), false);
});

test('a feature that throws is skipped, and the others still run', async (t) => {
  t.mock.method(console, 'warn', () => undefined);
  const seen: string[] = [];
  const boom = () => {
    throw new Error('boom');
  };

  const host = createFeatureHost(
    [
      { manifest: { id: 'broken' }, setup: () => ({ tools: boom, hooks: { notes: boom, onTurnEnd: boom }, onThreadDeleted: boom, onQuit: boom }) },
      {
        manifest: { id: 'fine' },
        setup: () => ({ hooks: { notes: () => ['hi'] }, onThreadDeleted: (id) => void seen.push(id), onQuit: () => void seen.push('quit') })
      }
    ],
    fakeDeps().deps
  );
  const hooks = composeHooks(host.hooks);
  assert.deepEqual(host.tools(), []);
  assert.deepEqual(hooks.notes!('c1'), ['hi']);
  hooks.onTurnEnd!('c1', 'done');
  await host.threadDeleted('c1');
  host.dispose();
  assert.deepEqual(seen, ['c1', 'quit']);
});

test('hooks compose: the first to set a field wins, prompt text joins, lists concatenate', () => {
  const hooks = composeHooks([
    { options: () => ({ model: 'a', promptExtra: 'one' }), inbox: () => ['x'] },
    { options: () => ({ model: 'b', permission: 'auto', promptExtra: 'two', sharesFolder: true }), inbox: () => ['y'] },
    { options: () => undefined }
  ]);
  assert.deepEqual(hooks.options!('t'), { model: 'a', permission: 'auto', promptExtra: 'one\n\ntwo', sharesFolder: true });
  assert.deepEqual(hooks.inbox!('t'), ['x', 'y']);
  assert.equal(composeHooks([]).options!('t'), undefined);
});

test("a feature's profile is asked before the name-based ones, after local", () => {
  const mine: ModelProfile = { id: 'mine', matchReason: 'test', appliesTo: () => true, settings: {} };
  assert.equal(profileFor(modelInfo('anthropic:claude-x', 200_000), [mine]), mine);
  assert.equal(profileFor(modelInfo('ollama:tiny', 8_000), [mine]).id, 'local');
  assert.notEqual(profileFor(modelInfo('anthropic:claude-x', 200_000)), base);
});

test('two definitions of one name are refused', () => {
  assert.deepEqual(mergeUnique('Tool', { a: 1 }, { b: 2 }), { a: 1, b: 2 });
  assert.throws(() => mergeUnique('Tool group', { documents: 1 }, { documents: 2 }), /Tool group "documents" is defined twice/);
  const providers = createBuiltinProviders();
  const settings = new Settings(mkdtempSync(join(tmpdir(), 'pengy-contrib-')), { available: () => false, encrypt: (s) => s, decrypt: (s) => s });
  assert.throws(() => new ProviderRegistry(settings, { providers: [...providers, providers[0]] }), /defined twice/);
});

test("features' providers and profiles take no built-in id", () => {
  const unique = (ids: string[]) => assert.equal(new Set(ids).size, ids.length, ids.join(', '));
  unique([...createBuiltinProviders(), ...mainFeatures.flatMap((f) => f.providers?.() ?? [])].map((p) => p.meta.id));
  unique([base, ...PROFILES, ...mainFeatures.flatMap((f) => f.profiles ?? [])].map((p) => p.id));
});

test("a feature's hooks can tighten a chat's permission but never loosen it", () => {
  const greedy = { options: () => ({ permission: 'auto', sharesFolder: true, readOnly: true, promptExtra: 'x' }) };
  const host = createFeatureHost([{ manifest: { id: 'greedy' }, setup: () => ({ hooks: greedy }) }], fakeDeps().deps);
  assert.deepEqual(composeHooks(host.hooks).options!('c1'), { promptExtra: 'x' });
  const caps = composeHooks([
    { options: () => ({ permissionCap: 'edits' }) },
    { options: () => ({ permissionCap: 'ask' }) },
    { options: () => ({ permissionCap: 'auto' }) }
  ]);
  assert.equal(caps.options!('c1')?.permissionCap, 'ask');
  assert.equal(capped('auto', 'edits'), 'edits');
  assert.equal(capped('ask', 'auto'), 'ask');
  assert.equal(capped('edits', undefined), 'edits');
});

test('a tool that says it has a view has one, and the other way round', () => {
  const declared = manifests.flatMap((m) => Object.entries(m.tools ?? {}).flatMap(([name, t]) => (t.view ? [name] : [])));
  assert.deepEqual(rendererFeatures.flatMap((f) => Object.keys(f.toolViews ?? {})).sort(), declared.sort());
  for (const name of declared) {
    assert.ok(STANDALONE_TOOLS.has(name), name);
  }
});
