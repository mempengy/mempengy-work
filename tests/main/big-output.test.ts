import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { z } from 'zod';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '@mempengy/core/agent/service';
import type { ChatResult } from '@langchain/core/outputs';

/** Asks for the `big` tool once, then answers; keeps the messages each call was given. */
class Probe extends BaseChatModel {
  seen: BaseMessage[][] = [];
  _llmType() {
    return 'probe';
  }

  bindTools() {
    return this;
  }

  async _generate(): Promise<ChatResult> {
    return { generations: [] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    this.seen.push(messages);
    const first = this.seen.length === 1;
    yield new ChatGenerationChunk({
      text: first ? '' : 'ok',
      message: new AIMessageChunk(first ? { content: '', tool_call_chunks: [{ id: 'c1', name: 'big', args: '{}', index: 0 }] } : { content: 'ok' })
    });
  }
}

const lines = (count: number) => Array.from({ length: count }, (_, i) => `src/file${i}.ts:${i}:const value${i} = compute(${i})`).join('\n');

test('a very large tool result reaches the model as a short preview with a pointer to the rest, not whole', async () => {
  const model = new Probe({});
  const big = tool(async () => lines(40_000), { name: 'big', description: 'returns a lot', schema: z.object({}) });
  const spill = mkdtempSync(join(tmpdir(), 'spill-'));
  const svc = new AgentService({ resolveModel: () => model, tools: () => [big], spillDir: spill });
  await svc.send({ threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'ws-')), model: 'x', permission: 'auto', mode: 'code' }, 'go', () => {});
  const second = model.seen[1];
  const result = second.find((message) => message.getType() === 'tool');
  assert.ok(result, 'the model was given the tool result');
  const text = typeof result!.content === 'string' ? result!.content : JSON.stringify(result!.content);
  const full = lines(40_000).length;
  assert.ok(text.length < full / 10, `the result was cut down (${text.length} of ${full} characters)`);
  assert.match(text, /large_tool_results|saved|truncated/i, 'and says where the rest is');
});
