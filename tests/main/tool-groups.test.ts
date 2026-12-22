import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, HumanMessage } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { AgentService } from '../../src/main/agent/service';
import { GROUP_NAMES, TOOL_GROUPS, deferTools, groupIndex, groupOf, loadedGroups, toolGroupTools } from '../../src/main/agent/tool-groups';
import { codingPrompt, systemPrompt } from '../../src/main/agent/prompts';
import { TOOLS } from '../../src/shared/policy';

test('every grouped tool is a tool the policy knows and in one group only', () => {
  const seen = new Set<string>();
  for (const [group, { tools }] of Object.entries(TOOL_GROUPS)) {
    for (const toolName of tools) {
      assert.ok(TOOLS[toolName], `${group}: ${toolName} has no policy entry`);
      if (group !== 'workers') {
        assert.ok(
          TOOLS[toolName].chats.includes('work') && TOOLS[toolName].chats.includes('code'),
          `${toolName} is code-only; it belongs in a code-only group`
        );
      }

      assert.ok(!seen.has(toolName), `${toolName} is in two groups`);
      seen.add(toolName);
    }
  }

  assert.ok(seen.size >= 30);
});

test('the core code tools are never held back', () => {
  for (const toolName of [
    'bash',
    'read_file',
    'edit_file',
    'multi_edit',
    'search',
    'ast_search',
    'git_diff',
    'run_checks',
    'task',
    'ask_user',
    'web_fetch',
    'use_tools',
    'memory_save'
  ]) {
    assert.equal(groupOf(toolName), undefined, toolName);
  }

  assert.equal(groupOf('read_document'), 'documents');
  assert.equal(groupOf('spawn_worker'), 'workers');
});

test('groups are read from the use_tools calls in the chat, and only valid ones count', () => {
  const call = (groups: unknown) => new AIMessage({ content: '', tool_calls: [{ id: 'u', name: 'use_tools', args: { groups } }] });
  assert.deepEqual([...loadedGroups([new HumanMessage('hi')])], []);
  assert.deepEqual([...loadedGroups([call(['office']), call(['browser', 'nope'])])].sort(), ['browser', 'office']);
  assert.deepEqual([...loadedGroups([new AIMessage({ content: '', tool_calls: [{ id: 'x', name: 'other', args: { groups: ['office'] } }] })])], []);
  assert.deepEqual([...loadedGroups(undefined)], []);
});

test('use_tools says what became available and rejects an unknown group', async () => {
  const groupTool = toolGroupTools()[0] as unknown as { invoke: (input: unknown) => Promise<string> };
  assert.match(await groupTool.invoke({ groups: ['visuals'] }), /Now available: visuals: flow_create/);
  await assert.rejects(groupTool.invoke({ groups: ['nope'] }));
});

test('the coding prompt lists the groups', () => {
  const prompt = codingPrompt({ enabled: true, network: false }, '');
  assert.match(prompt, /use_tools/);
  for (const group of GROUP_NAMES) {
    assert.ok(prompt.includes(group), group);
  }

  assert.ok(groupIndex().length < 900);
});

/** Calls use_tools for documents on its first step, then tries artifact_create, then a hidden browser tool, then answers. Remembers what each call offered. */
class Script extends BaseChatModel {
  offered: string[][] = [];
  step = 0;
  _llmType() {
    return 'script';
  }

  bindTools(tools: { name?: string; function?: { name: string } }[]) {
    this.offered.push(tools.map((groupTool) => groupTool.name ?? groupTool.function?.name ?? '?'));

    return this as never;
  }

  async _generate(): Promise<never> {
    throw new Error('streams only');
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    const callIndex = this.step++;
    const call = (id: string, name: string, args: object) =>
      new AIMessageChunk({ content: '', tool_call_chunks: [{ id, name, args: JSON.stringify(args), index: 0 }] });
    const script = [
      () => call('c1', 'artifact_create', { title: 'x' }),
      () => call('c2', 'use_tools', { groups: ['documents'] }),
      () => call('c3', 'artifact_create', { title: 'x' })
    ];
    const message = script[callIndex]?.() ?? new AIMessageChunk({ content: 'done' });
    yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
  }
}

const fake = (name: string, out = 'made') => tool(async () => out, { name, description: name, schema: z.object({ title: z.string().optional() }) });

test('in a code chat the grouped tools are hidden until use_tools; a call before that is refused; after it they work', async () => {
  const model = new Script({});
  const tools = [fake('artifact_create', 'artifact made'), fake('browser_navigate'), fake('bash'), ...toolGroupTools()];
  const svc = new AgentService({ resolveModel: () => model as never, tools: () => tools });
  const events: { type: string; output?: string; error?: boolean; name?: string }[] = [];
  await svc.send({ threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'groups-')), model: 'x', permission: 'auto', mode: 'code' } as never, 'go', (e) =>
    events.push(e as never)
  );
  assert.ok(model.offered[0].includes('bash') && model.offered[0].includes('use_tools'));
  assert.ok(!model.offered[0].includes('artifact_create') && !model.offered[0].includes('browser_navigate'), model.offered[0].join(','));
  const ends = events.filter((e) => e.type === 'tool_end');
  assert.match(String(ends[0].output), /"documents" tool group, which is not loaded yet/);
  assert.equal(ends[0].error, true);
  assert.match(String(ends[1].output), /Now available: documents/);
  assert.equal(ends[2].output, 'artifact made');
  const last = model.offered.at(-1)!;
  assert.ok(last.includes('artifact_create') && !last.includes('browser_navigate'), last.join(','));
});

test('a work chat starts with documents but without visuals, office and browser, and can load them', async () => {
  const model = new Script({});
  const tools = [
    fake('artifact_create', 'artifact made'),
    fake('flow_create'),
    fake('office_create'),
    fake('browser_navigate'),
    fake('web_search'),
    ...toolGroupTools()
  ];
  const svc = new AgentService({ resolveModel: () => model as never, tools: () => tools });
  await svc.send({ threadId: 'W', workspace: mkdtempSync(join(tmpdir(), 'groups-')), model: 'x', permission: 'auto', mode: 'work' } as never, 'go', () => {});
  const first = model.offered[0];
  for (const toolName of ['artifact_create', 'web_search', 'use_tools']) {
    assert.ok(first.includes(toolName), toolName);
  }

  for (const toolName of ['flow_create', 'office_create', 'browser_navigate']) {
    assert.ok(!first.includes(toolName), toolName);
  }
});

test('loading a group hands over its guide, and the work prompt no longer carries it', async () => {
  const groupTool = toolGroupTools()[0] as unknown as { invoke: (input: unknown) => Promise<string> };
  const out = await groupTool.invoke({ groups: ['visuals', 'office'] });
  assert.match(out, /a2ui_show to render one directly in your chat reply/);
  assert.match(out, /\[\[html:<id>\|<title>\]\]/);
  assert.match(out, /office_create \(not with a script/);
  assert.doesNotMatch(await groupTool.invoke({ groups: ['documents'] }), /a2ui|office_create/);
  const work = systemPrompt({ enabled: true, network: false }, '');
  for (const gone of ['a2ui_show', 'flow_create', 'html_create', 'office_create', 'pptx_edit', 'browser_show']) {
    assert.ok(!work.includes(gone), gone);
  }

  for (const kept of ['artifact_create', 'artifact_section', 'web_fetch', 'use_tools', 'visuals (', 'office (', 'browser (']) {
    assert.ok(work.includes(kept), kept);
  }

  assert.ok(!work.includes('documents ('), 'documents are not held back in a work chat');
});

test('the middleware leaves other tools alone', async () => {
  const mw = deferTools() as unknown as { wrapToolCall: (request: unknown, handler: () => Promise<string>) => Promise<unknown> };
  assert.equal(await mw.wrapToolCall({ toolCall: { name: 'bash', id: 'x' }, state: { messages: [] } }, async () => 'ran'), 'ran');
});
