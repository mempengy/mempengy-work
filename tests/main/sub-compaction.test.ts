import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { AgentService } from '@mempengy/core/agent/service';
import { textOf } from '@mempengy/core/agent/messages';
import { applyEvent, emptyState } from '@mempengy/shared/transcript';
import type { AgentEvent } from '@mempengy/shared/events';

/** A chat that hands one question to the explorer, which reads a file in pieces until its history outgrows its window. */
class Reader extends BaseChatModel {
  private reads = 0;
  readonly observed: string[] = [];
  constructor() {
    super({});
  }

  _llmType() {
    return 'reader';
  }

  bindTools() {
    return this;
  }

  private answer(messages: BaseMessage[]): AIMessage {
    this.observed.push(messages.map((message) => textOf(message.content)).join('\n'));
    const system = messages[0].text;
    if (system.startsWith('You are a conversation summarizer') || messages[0].text.startsWith('Summarize the coding session')) {
      return new AIMessage('SUMMARY OF THE READS');
    }

    if (system.includes('You explore a code project')) {
      this.reads++;

      return this.reads <= 20
        ? new AIMessage({
            content: '',
            tool_calls: [{ id: `read${this.reads}`, name: 'read_file', args: { file_path: '/big.txt', offset: this.reads, limit: 8 } }]
          })
        : new AIMessage('report');
    }

    return messages.at(-1)!.getType() === 'human'
      ? new AIMessage({ content: '', tool_calls: [{ id: 'delegate', name: 'task', args: { subagent_type: 'explorer', description: 'Read it' } }] })
      : new AIMessage('done');
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const message = this.answer(messages);

    return { generations: [{ message, text: message.text }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    const message = this.answer(messages);
    const toolCallChunks = (message.tool_calls ?? []).map((call, index) => ({ id: call.id, name: call.name, args: JSON.stringify(call.args), index }));
    yield new ChatGenerationChunk({ text: message.text, message: new AIMessageChunk({ content: message.text, tool_call_chunks: toolCallChunks }) });
  }
}

test('a helper summarizes at the app’s limits, and its summary stays in its own trace', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'sub-compaction-'));
  writeFileSync(join(workspace, 'big.txt'), `${'word '.repeat(60)}\n`.repeat(150));
  const model = new Reader();
  const service = new AgentService({ resolveModel: async () => model, contextLimit: () => 12_000 });
  const events: AgentEvent[] = [];
  await service.send({ threadId: 'sub-compaction', workspace, model: 'x', permission: 'auto', mode: 'code', steer: async () => [] }, 'go', (event) =>
    events.push(event)
  );

  const summaries = events.filter((event) => event.type === 'compacted' || event.type === 'summary_token');
  assert.ok(
    summaries.some((event) => event.type === 'compacted'),
    'the explorer summarized'
  );
  assert.ok(
    summaries.some((event) => event.type === 'summary_token'),
    'and said so while writing'
  );
  assert.ok(summaries.every((event) => event.task === 'delegate'));
  assert.ok(model.observed.some((input) => input.includes('[Mempengy continuation context]')));
  assert.ok(model.observed.some((input) => input.includes('Useful read ranges')));
  for (const input of model.observed) {
    assert.ok(input.split('[Mempengy continuation context]').length <= 2, 'the projection contains at most one continuation block');
  }

  const state = events.reduce((current, event) => applyEvent(current, event, 1), emptyState());
  assert.ok(!state.blocks.some((block) => block.kind === 'compacted'), 'nothing in the chat');
  assert.ok(state.subs?.delegate.blocks.some((block) => block.kind === 'compacted'));
});
