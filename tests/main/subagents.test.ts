import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { ToolMessage } from 'langchain';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '../../src/main/agent/service';
import { gitTools } from '../../src/main/agent/tools/git-tools';
import { EXPLORER, REVIEWER } from '../../src/main/agent/subagents';
import { onlyTools, READ_TOOLS } from '../../src/main/agent/tool-filters';
import type { AgentEvent } from '../../src/shared/events';
import type { ChatResult } from '@langchain/core/outputs';

/** The one hook these tests call, loosely typed so a fake request can be passed. */
type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

type Chunk = ConstructorParameters<typeof AIMessageChunk>[0];

/** Calls `task` for the named sub-agent on the first model call, then answers; remembers the tools each binding offered. */
class Recorder extends BaseChatModel {
  bindings: string[][] = [];
  calls = 0;
  constructor(
    private sub: string,
    private asks = true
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

    return [{ content: 'ok' }];
  }

  private get root(): Recorder {
    return Object.getPrototypeOf(this) === Recorder.prototype ? this : (Object.getPrototypeOf(this) as Recorder);
  }

  async _generate(): Promise<ChatResult> {
    return { generations: [{ message: new AIMessageChunk({ content: 'ok' }), text: 'ok' }] };
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    for (const chunk of this.next()) {
      const message = new AIMessageChunk(chunk);
      yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
    }
  }
}

async function offeredTo(sub: string): Promise<string[]> {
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

  return model.bindings[1];
}

test('the explorer and reviewer see only reading tools, though the framework would give them the file and shell tools', async () => {
  for (const sub of [EXPLORER.name, REVIEWER.name]) {
    const tools = await offeredTo(sub);
    assert.ok(tools.includes('read_file') && tools.includes('git_diff'), `${sub}: ${tools.join(',')}`);
    for (const bad of ['write_file', 'edit_file', 'execute', 'task', 'write_todos']) {
      assert.ok(!tools.includes(bad), `${sub} must not get ${bad}`);
    }

    assert.ok(
      tools.every((tool) => READ_TOOLS.includes(tool)),
      `${sub}: ${tools.join(',')}`
    );
  }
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
