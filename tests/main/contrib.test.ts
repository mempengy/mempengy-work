import { openFeatureDatabases } from '../support/db-fixture';
import '../renderer/page-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mainFeatures } from '@mempengy/features/main';
import { rendererFeatures } from '@mempengy/features/renderer';
import { manifests } from '@mempengy/shared/features/registry';
import { createFeatureHost, type HostDeps } from '@mempengy/core/contrib-host/host';
import { base, profileFor, modelInfo, PROFILES, type ModelProfile } from '@mempengy/core/agent/profiles';
import { ProviderRegistry, createBuiltinProviders } from '@mempengy/core/agent/providers';
import { Settings } from '@mempengy/core/settings';
import { capped, composeHooks } from '@mempengy/core/run-hooks';
import { TOOL_GROUPS, CONTRIB_GROUPS, GROUP_NAMES, WORK_DEFERRED } from '@mempengy/core/agent/tool-groups';
import { STANDALONE_TOOLS } from '@mempengy/shared/transcript';
import { channelOf, mergeUnique, type ContribEvent } from '@mempengy/shared/contrib';

function fakeDeps() {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-contrib-'));
  const sent: ContribEvent[] = [];
  let invalidated = 0;
  const deps: HostDeps = {
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    openDatabase: openFeatureDatabases(join(dir, 'databases')),
    chat: (id) => (id === 'c1' || id === 'side' ? { id, mode: 'work', title: id } : undefined),
    resourceIdOf: (id) => (id === 'side' ? 'c1' : id),
    rootOf: () => null,
    spawnIsolated: () => {
      throw new Error('This test starts no programs.');
    },
    astGrep: async () => null,
    invalidateAgents: () => void invalidated++,
    windowOfSender: () => undefined,
    send: (e) => sent.push(e)
  };

  return { dir, deps, sent, invalidated: () => invalidated };
}

const ipcOf = (host: Awaited<ReturnType<typeof createFeatureHost>>) => {
  const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>();
  host.registerIpc((channel, listener) => void handlers.set(channel, listener));

  return (feature: string, method: string, ...args: unknown[]) => handlers.get(channelOf(feature, method))!(null, ...args);
};

type Invokable = { name: string; invoke: (input: object, config: object) => Promise<string> };

test('every manifest has a unique id and names everything after it', () => {
  assert.equal(new Set(manifests.map((manifest) => manifest.id)).size, manifests.length);
  for (const manifest of manifests) {
    assert.match(manifest.id, /^[a-z][a-z0-9-]*$/);
    for (const name of [...Object.keys(manifest.tools ?? {}), ...Object.keys(manifest.toolGroups ?? {})]) {
      const prefix = manifest.toolPrefix ?? manifest.id;
      assert.ok(name === prefix || name.startsWith(`${prefix}_`) || name === manifest.id, `${manifest.id}: ${name}`);
    }

    for (const group of Object.values(manifest.toolGroups ?? {})) {
      for (const toolName of group.tools) {
        assert.ok(manifest.tools?.[toolName], `${manifest.id}: ${toolName} is in a group but not in tools`);
      }
    }
  }
});

test('every main feature is listed in contrib/shared, so its tables reach the core', () => {
  for (const feature of mainFeatures) {
    assert.ok(manifests.includes(feature.manifest), feature.manifest.id);
  }
});

test("a feature's groups are optional and leave the standard lists alone", () => {
  for (const name of CONTRIB_GROUPS) {
    assert.ok(TOOL_GROUPS[name].optional);
    assert.ok(!GROUP_NAMES.includes(name) && !WORK_DEFERRED.includes(name));
  }
});

test('the scratchpad: off until switched on, then tools, notes, events and cleanup', async () => {
  const deps = fakeDeps();
  const host = await createFeatureHost(
    mainFeatures.filter((manifest) => manifest.manifest.id === 'scratchpad'),
    deps.deps
  );
  const call = ipcOf(host);
  const hooks = composeHooks(host.hooks);

  assert.deepEqual(host.tools(), []);
  call('scratchpad', 'write', 'c1', 'ship on Friday');
  assert.deepEqual(hooks.notes!('c1'), []);

  call('scratchpad', 'setEnabled', true);
  assert.equal(deps.invalidated(), 1);
  assert.equal(hooks.notes!('side').length, 0, 'a chat that shares the note is not told');
  assert.equal(hooks.notes!('c1').length, 1);
  assert.equal(hooks.notes!('c1').length, 0, 'told once');

  const tools = host.tools() as unknown as Invokable[];
  const run = (name: string, args: object) => tools.find((tool) => tool.name === name)!.invoke(args, { configurable: { thread_id: 'side' } });
  assert.deepEqual(tools.map((tool) => tool.name).sort(), Object.keys(manifests.find((manifest) => manifest.id === 'scratchpad')!.tools!).sort());
  assert.equal(await run('scratchpad_read', {}), 'ship on Friday');
  await run('scratchpad_write', { text: 'shipped' });
  assert.deepEqual(deps.sent, [{ feature: 'scratchpad', name: 'changed', payload: { threadId: 'c1', text: 'shipped' } }]);
  assert.equal(call('scratchpad', 'read', 'c1'), 'shipped');
  assert.equal(readFileSync(join(deps.dir, 'config', 'scratchpad.json'), 'utf8').includes('true'), true);

  assert.throws(() => call('scratchpad', 'read', '../../secrets'), /No such chat/);
  await host.threadForked('c1', 'fork');
  assert.equal(readFileSync(join(deps.dir, 'data', 'scratchpad', 'fork.json'), 'utf8').includes('shipped'), true);
  await host.threadDeleted('c1');
  assert.equal(existsSync(join(deps.dir, 'data', 'scratchpad', 'c1.json')), false);
});

test('a feature that throws is skipped, and the others still run', async (context) => {
  context.mock.method(console, 'warn', () => undefined);
  const seen: string[] = [];
  const boom = () => {
    throw new Error('boom');
  };

  const host = await createFeatureHost(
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
  await host.dispose();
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
  const settings = new Settings(mkdtempSync(join(tmpdir(), 'pengy-contrib-')), {
    available: () => false,
    encrypt: (secret) => secret,
    decrypt: (secret) => secret
  });
  assert.throws(() => new ProviderRegistry(settings, { providers: [...providers, providers[0]] }), /defined twice/);
});

test("features' providers and profiles take no built-in id", () => {
  const unique = (ids: string[]) => assert.equal(new Set(ids).size, ids.length, ids.join(', '));
  unique([...createBuiltinProviders(), ...mainFeatures.flatMap((feature) => feature.providers?.() ?? [])].map((provider) => provider.meta.id));
  unique([base, ...PROFILES, ...mainFeatures.flatMap((feature) => feature.profiles ?? [])].map((provider) => provider.id));
});

test("a feature's hooks can tighten a chat's permission but never loosen it", async () => {
  const greedy = { options: () => ({ permission: 'auto', sharesFolder: true, readOnly: true, promptExtra: 'x' }) };
  const host = await createFeatureHost([{ manifest: { id: 'greedy' }, setup: () => ({ hooks: greedy }) }], fakeDeps().deps);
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
  const declared = manifests.flatMap((manifest) => Object.entries(manifest.tools ?? {}).flatMap(([name, tool]) => (tool.view ? [name] : [])));
  assert.deepEqual(rendererFeatures.flatMap((feature) => Object.keys(feature.toolViews ?? {})).sort(), declared.sort());
  for (const name of declared) {
    assert.ok(STANDALONE_TOOLS.has(name), name);
  }
});
