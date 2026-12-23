import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { interruptFor } from '../../src/main/agent/permissions';
import { McpManager } from '../../src/main/agent/mcp';
import { settingsTools } from '../../src/main/agent/tools/settings-tools';
import { TOOL_GROUPS } from '../../src/main/agent/tool-groups';
import { PluginManager } from '../../src/main/plugins';
import { SkillStore } from '../../src/main/skills';
import { maskSecrets } from '../../src/shared/mask-secrets';

const scratch = (name: string) => mkdtempSync(join(tmpdir(), `pengy-${name}-`));

function setup({ isWorker = false } = {}) {
  const open = scratch('open');
  const chat = scratch('chat');
  let disabled: string[] = [];
  const skills = new SkillStore(join(scratch('skills'), 'skills'), {
    getWorkspace: () => open,
    getDisabled: () => disabled,
    setDisabled: (ids) => {
      disabled = ids;
    }
  });
  const plugins = new PluginManager(scratch('plugins'));
  const mcp = new McpManager(join(scratch('mcp'), 'mcp.json'));
  const tools = settingsTools({ skills, plugins, mcp, isWorker: () => isWorker });
  const byName = new Map<string, { invoke: (args: object, config: object) => Promise<unknown> }>(tools.map((tool) => [tool.name, tool as never]));
  const call = (name: string, args: object, configurable: object = {}) =>
    byName.get(name)!.invoke(args, { configurable: { thread_id: 't1', workspace: chat, ...configurable } }) as Promise<string>;

  return { open, chat, skills, mcp, tools, call, disabledIds: () => disabled };
}

const skill = { name: 'release-notes', description: 'Write release notes', body: 'List the changes.' };

test('the group names exactly the tools there are', () => {
  assert.deepEqual(
    setup()
      .tools.map((tool) => tool.name)
      .sort(),
    [...TOOL_GROUPS.settings.tools].sort()
  );
});

test("a project skill goes into the chat's folder, not the folder open in the window", async () => {
  const { open, chat, call, disabledIds } = setup();
  assert.match(await call('skill_create', { ...skill, scope: 'project' }), /project:release-notes/);
  assert.ok(existsSync(join(chat, '.pengy/skills/release-notes/SKILL.md')));
  assert.ok(!existsSync(join(open, '.pengy')));
  assert.match(await call('skill_read', { id: 'project:release-notes' }), /List the changes/);
  await call('skill_set', { id: 'project:release-notes', enabled: false });
  assert.deepEqual(disabledIds(), ['project:release-notes']);
  await call('skill_remove', { id: 'project:release-notes' });
  assert.ok(!existsSync(join(chat, '.pengy/skills/release-notes')));
});

test('a skills folder that links out of the project is refused', async () => {
  const { chat, call } = setup();
  const outside = scratch('outside');
  mkdirSync(join(outside, 'keep'));
  writeFileSync(join(outside, 'keep', 'SKILL.md'), '---\nname: keep\ndescription: "Keep me"\n---\n');
  mkdirSync(join(chat, '.pengy'));
  symlinkSync(outside, join(chat, '.pengy/skills'));
  assert.match(await call('skill_create', { ...skill, scope: 'project' }), /^Error/);
  assert.match(await call('skill_remove', { id: 'project:keep' }), /^Error/);
  assert.ok(existsSync(join(outside, 'keep', 'SKILL.md')));
  assert.ok(!existsSync(join(outside, 'release-notes')));
});

test('sub-agents and workers are refused, and a sub-agent sees no card', async () => {
  assert.match(await setup().call('extensions_list', { kind: 'skills' }, { ls_agent_type: 'subagent' }), /Only the main chat/);
  assert.match(await setup({ isWorker: true }).call('extensions_list', { kind: 'skills' }), /Only the main chat/);
  const review = interruptFor('auto').plugin_add;
  assert.deepEqual(review.allowedDecisions, ['approve', 'reject']);
  assert.equal(review.when?.({ toolCall: { args: {} }, runtime: { configurable: { thread_id: 't1' } } }), true);
  assert.equal(review.when?.({ toolCall: { args: {} }, runtime: { configurable: { thread_id: 't1', ls_agent_type: 'subagent' } } }), false);
});

test('a connector is added without secrets, and none is shown to the model', async () => {
  const { mcp, call } = setup();
  assert.match(await call('connector_add', { name: 'web', target: 'https://example.invalid/mcp?api_key=abc123' }), /holds a password, key or token/);
  assert.deepEqual(mcp.configured(), []);
  await mcp.save('mine', { target: 'run-server --token abc123', secrets: [{ name: 'API_KEY', value: 'zzz999' }] });
  const listed = await call('extensions_list', { kind: 'connectors' });
  assert.match(listed, /run-server --token …/);
  assert.doesNotMatch(listed, /abc123|zzz999/);
  await call('connector_remove', { name: 'mine' });
  assert.match(await call('connector_remove', { name: 'mine' }), /no connector/);
});

test('secrets are masked, and ordinary addresses are left alone', () => {
  for (const [text, masked] of [
    ['https://me:pw@host.test/mcp', 'https://…@host.test/mcp'],
    ['https://host.test/mcp?access_token=abc&page=2', 'https://host.test/mcp?access_token=…&page=2'],
    ['serve --api-key=abc123 --port 80', 'serve --api-key=… --port 80'],
    ['API_TOKEN=abc123 serve', 'API_TOKEN=… serve'],
    ['npx -y @scope/server /path', 'npx -y @scope/server /path'],
    ['https://host.test/mcp?project=alpha', 'https://host.test/mcp?project=alpha']
  ]) {
    assert.equal(maskSecrets(text), masked);
  }
});

test('a reload during a run leaves its connections open until the run lets go', async () => {
  const mcp = new McpManager(join(scratch('mcp'), 'mcp.json'));
  const closed: string[] = [];
  const inside = mcp as unknown as { clients?: { close(): Promise<void> }[] };
  inside.clients = [{ close: async () => void closed.push('old') }];
  const first = mcp.hold();
  const second = mcp.hold();
  await mcp.reload();
  first();
  first();
  assert.deepEqual(closed, []);
  second();
  assert.deepEqual(closed, ['old']);
});
