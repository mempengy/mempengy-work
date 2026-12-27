import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool, ToolMessage } from 'langchain';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '@mempengy/core/agent/service';
import { gitTools } from '@mempengy/features/git/tools';
import { shellGuard } from '@mempengy/features/computer/server/shell-guard';
import { EXPLORER, REVIEWER } from '@mempengy/core/agent/subagents';
import { onlyTools, READ_TOOLS } from '@mempengy/core/agent/tool-filters';
import { generalPurposeHelper } from '@mempengy/core/agent/general-purpose';
import { base } from '@mempengy/core/agent/profiles';
import { z } from 'zod';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { AgentDeps } from '@mempengy/core/agent/service';
import type { AgentEvent, PermissionMode } from '@mempengy/shared/events';
import type { ChatResult } from '@langchain/core/outputs';
import type { BaseMessage } from '@langchain/core/messages';

/** The one hook these tests call, loosely typed so a fake request can be passed. */
type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

type Chunk = ConstructorParameters<typeof AIMessageChunk>[0];

/** Calls `task` for the named sub-agent on the first model call, then answers; remembers the tools each binding offered. */
class Recorder extends BaseChatModel {
  bindings: string[][] = [];
  prompts: string[] = [];
  calls = 0;
  constructor(
    private sub: string,
    private asks = true,
    /** What each call after the delegating one answers, in order; "ok" once they run out. */
    private replies: Chunk[] = []
  ) {
    super({});
  }

  _llmType() {
    return 'recorder';
  }

  bindTools(tools: { name?: string; function?: { name: string } }[]) {
    this.root.bindings.push(tools.map((tool) => tool.name ?? tool.function?.name ?? '?'));
    const copy = Object.create(this) as Recorder;

    return copy;
  }

  private next(): Chunk[] {
    const callIndex = this.root.calls++;
    if (this.asks && callIndex === 0) {
      return [
        {
          content: '',
          tool_call_chunks: [{ id: 't1', name: 'task', args: JSON.stringify({ description: 'where is auth handled', subagent_type: this.sub }), index: 0 }]
        }
      ];
    }

    return [this.replies[callIndex - 1] ?? { content: 'ok' }];
  }

  private get root(): Recorder {
    return Object.getPrototypeOf(this) === Recorder.prototype ? this : (Object.getPrototypeOf(this) as Recorder);
  }

  async _generate(): Promise<ChatResult> {
    return { generations: [{ message: new AIMessageChunk({ content: 'ok' }), text: 'ok' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    this.root.prompts.push(JSON.stringify(messages[0]?.content ?? ''));
    for (const chunk of this.next()) {
      const message = new AIMessageChunk(chunk);
      yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
    }
  }
}

async function offeredTo(sub: string): Promise<{ tools: string[]; prompts: string[] }> {
  const model = new Recorder(sub);
  const svc = new AgentService({ resolveModel: () => model, tools: () => gitTools() });
  const events: AgentEvent[] = [];
  await svc.send({ threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'sub-')), model: 'x', permission: 'auto', mode: 'code' }, 'go', (e) => events.push(e));
  // The first binding is the main agent's tool list, the second is the sub-agent's.
  assert.ok(model.bindings.length >= 2, `the sub-agent ran (${model.bindings.length} bindings)`);
  assert.ok(
    model.bindings[0].includes('write_file') && model.bindings[0].includes('task'),
    'the main agent has the writing tools, so the limit below means something'
  );

  return { tools: model.bindings[1], prompts: model.prompts };
}

test('the explorer and reviewer see only reading tools, though the framework would give them the file and shell tools', async () => {
  for (const sub of [EXPLORER.name, REVIEWER.name]) {
    const { tools, prompts } = await offeredTo(sub);
    assert.ok(tools.includes('read_file') && tools.includes('git_diff'), `${sub}: ${tools.join(',')}`);
    for (const bad of ['write_file', 'edit_file', 'execute', 'task', 'write_todos']) {
      assert.ok(!tools.includes(bad), `${sub} must not get ${bad}`);
    }

    assert.ok(
      tools.every((tool) => READ_TOOLS.includes(tool)),
      `${sub}: ${tools.join(',')}`
    );
    assert.match(prompts[0], new RegExp(`task \\(${sub}\\):`), 'lead prompt only recommends an available helper');
    assert.equal((prompts[1].match(/<code-capability-guidance>/g) ?? []).length, 1, 'helper request has one guidance block');
    assert.match(prompts[1], /read_file:/, 'helper prompt guidance follows its read-only tools');
    assert.doesNotMatch(prompts[1], /task \(/, 'read-only helper is not told to delegate');
  }
});

test('builder provider guidance follows its separate filtered request', async () => {
  const main = new Recorder('builder');
  const builder = new Recorder('builder', false);
  const svc = new AgentService({
    resolveModel: (id) => (id === 'builder-model' ? builder : main),
    tools: () => gitTools(),
    orchestrator: () => ({ isOn: true, design: 'main-model', build: 'builder-model', explore: '' })
  });
  await svc.send(
    {
      threadId: 'builder-guidance',
      workspace: mkdtempSync(join(tmpdir(), 'sub-builder-')),
      model: 'main-model',
      permission: 'auto',
      mode: 'code',
      isOrchestrated: true
    },
    'go',
    () => {}
  );

  assert.ok(main.prompts[0].includes('task (builder):'));
  assert.equal((builder.prompts[0].match(/<code-capability-guidance>/g) ?? []).length, 1);
  assert.match(builder.prompts[0], /read_file:/);
  assert.doesNotMatch(builder.prompts[0], /run_checks:/);
  assert.doesNotMatch(builder.prompts[0], /task \(/);
  assert.ok(!builder.bindings[0].includes('run_checks'));
  assert.ok(!builder.bindings[0].includes('task'));
});

test('a call to a tool outside the list is refused with a message', async () => {
  const mw = onlyTools(['read_file']) as unknown as Middleware;
  let ran = 0;
  const result = await mw.wrapToolCall({ toolCall: { id: 'c', name: 'write_file', args: {} } }, async () => {
    ran++;

    return new ToolMessage({ content: 'wrote', tool_call_id: 'c' });
  });
  assert.equal(ran, 0);
  assert.equal(result.status, 'error');
  assert.match(String(result.content), /not available to you/);
  const reply = await mw.wrapToolCall(
    { toolCall: { id: 'c', name: 'read_file', args: {} } },
    async () => new ToolMessage({ content: 'ok', tool_call_id: 'c' })
  );
  assert.equal(reply.content, 'ok');
});

test("a helper with its own model runs on that model, and the chat model does not run the helper's work", async () => {
  const main = new Recorder(EXPLORER.name);
  const helper = new Recorder(EXPLORER.name, false);
  const svc = new AgentService({
    resolveModel: (id) => (id === 'helper' ? helper : main),
    tools: () => gitTools(),
    helperModels: () => ({ explore: 'helper' })
  });
  await svc.send({ threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'sub-')), model: 'main', permission: 'auto', mode: 'code' }, 'go', () => {});
  assert.ok(helper.bindings.length >= 1, 'the explorer used the helper model');
  assert.ok(helper.bindings[0].includes('read_file') && !helper.bindings[0].includes('write_file'), 'with its read-only tools');
  assert.ok(
    main.bindings.every((binding) => binding.includes('write_file')),
    'the chat model only ran as the chat itself (its calls before and after the helper), never as the read-only helper'
  );
});

test('a helper model that cannot be built is skipped: the chat model does the work', async () => {
  const main = new Recorder(EXPLORER.name);
  const svc = new AgentService({
    resolveModel: (id) => {
      if (id === 'broken') {
        throw new Error('No API key');
      }

      return main;
    },
    tools: () => gitTools(),
    helperModels: () => ({ explore: 'broken' })
  });
  await svc.send({ threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'sub-')), model: 'main', permission: 'auto', mode: 'code' }, 'go', () => {});
  assert.ok(main.bindings.length >= 2, 'the explorer ran on the chat model');
});

const callTool = (id: string, name: string, args: object): Chunk => ({
  content: '',
  tool_call_chunks: [{ id, name, args: JSON.stringify(args), index: 0 }]
});
const writeCall = callTool('w1', 'write_file', { file_path: '/new.txt', content: 'hi' });

/** Has a `general-purpose` helper in a code chat make one call, and says what came of it. */
async function helperCalls(toolCall: Chunk, { permission = 'auto', ...deps }: AgentDeps & { permission?: PermissionMode } = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'sub-'));
  const model = new Recorder('general-purpose', true, [toolCall]);
  const svc = new AgentService({ resolveModel: () => model, tools: () => gitTools(), ...deps });
  const events: AgentEvent[] = [];
  await svc.send({ threadId: 'T', workspace, model: 'x', permission, mode: 'code' }, 'go', (e) => events.push(e));
  const result = events.find((event) => event.type === 'tool_end' && event.id === 'w1');

  return { events, model, result: JSON.stringify(result), hasWritten: existsSync(join(workspace, 'new.txt')) };
}

test('in plan mode a general-purpose helper cannot change a file, in any permission mode', async () => {
  for (const permission of ['ask', 'edits', 'auto'] as const) {
    const { result, hasWritten } = await helperCalls(writeCall, { permission, isPlanning: () => true });
    assert.equal(hasWritten, false, `${permission}: the file was written`);
    assert.match(result, /Plan mode is on/, permission);
  }
});

test('out of plan mode the helper writes, and asks first where the mode asks', async () => {
  for (const permission of ['edits', 'auto'] as const) {
    const { hasWritten } = await helperCalls(writeCall, { permission, isPlanning: () => false });
    assert.equal(hasWritten, true, permission);
  }

  const asked = await helperCalls(writeCall, { permission: 'ask', isPlanning: () => false });
  assert.equal(asked.hasWritten, false, 'nothing is written before the user approves');
  assert.ok(asked.events.some((event) => event.type === 'interrupt'));
});

test("the helper is offered the chat's tools, connected servers' included, and none for delegating", async () => {
  const external = tool(async () => 'posted', { name: 'slack_post', description: 'post', schema: z.object({}) });
  const { model } = await helperCalls(writeCall, { externalTools: async () => [external] });
  const offered = model.bindings[1];
  for (const name of ['read_file', 'write_file', 'edit_file', 'git_diff', 'slack_post']) {
    assert.ok(offered.includes(name), `${name}: ${offered.join(',')}`);
  }

  assert.ok(!offered.includes('task'), offered.join(','));
});

test("a profile that lists other helpers does not bring back the framework's unguarded one", async () => {
  const { result, hasWritten } = await helperCalls(writeCall, {
    isPlanning: () => true,
    profileFor: () => ({ ...base, settings: { ...base.settings, subagents: ['researcher'] } })
  });
  assert.equal(hasWritten, false);
  assert.match(result, /Plan mode is on/);
});

test('the helper cannot drive other apps through the shell, as the chat cannot', async () => {
  let ran = 0;
  const bash = tool(
    async () => {
      ran++;

      return 'ran';
    },
    { name: 'bash', description: 'run', schema: z.object({ command: z.string() }) }
  );
  const access = tool(async () => 'ok', { name: 'computer_request_access', description: 'ask', schema: z.object({}) });
  const { result } = await helperCalls(callTool('w1', 'bash', { command: 'osascript -e \'tell application "Mail" to activate\'' }), {
    tools: () => [bash, access],
    extension: { middleware: () => [shellGuard()] },
    seesImages: () => true
  });
  assert.equal(ran, 0);
  assert.match(result, /Do not see or control other apps/);
});

test("the helper keeps what the framework tunes for the chat's model", () => {
  const modelOf = (name: string, id: string) => ({ getName: () => name, modelName: id }) as unknown as BaseLanguageModel;
  const plain = generalPurposeHelper(modelOf('Other', 'x'), {})!;
  const claude = generalPurposeHelper(modelOf('ChatAnthropic', 'claude-sonnet-4-6'), {})!;
  assert.ok(String(claude.systemPrompt).startsWith(`${plain.systemPrompt}\n\n`), 'the suffix for this model is added');
  const sol = generalPurposeHelper(modelOf('ChatOpenAI', 'gpt-6.1-sol'), {})!;
  assert.notEqual(sol.description, plain.description);
});
