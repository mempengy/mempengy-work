// Pipeline spike: real deepagents graph + scripted model (no API key needed).
// Run: npx tsx tools/scripts/spike-agent.ts
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '@mempengy/core/agent/service';
import type { AgentEvent } from '@mempengy/shared/events';

class ScriptedModel extends BaseChatModel {
  i = 0;
  constructor(private script: AIMessage[]) {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  async _generate(): Promise<ChatResult> {
    const message = this.script[Math.min(this.i++, this.script.length - 1)];

    return { generations: [{ message, text: typeof message.content === 'string' ? message.content : '' }] };
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    const message = this.script[Math.min(this.i++, this.script.length - 1)];
    const words = (typeof message.content === 'string' ? message.content : '').split(/(?<= )/);
    for (const word of words) {
      yield new ChatGenerationChunk({ text: word, message: new AIMessageChunk({ content: word }) });
    }

    yield new ChatGenerationChunk({
      text: '',
      message: new AIMessageChunk({
        content: '',
        tool_call_chunks: (message.tool_calls ?? []).map((call, idx) => ({
          name: call.name,
          args: JSON.stringify(call.args),
          id: call.id,
          index: idx,
          type: 'tool_call_chunk' as const
        }))
      })
    });
  }
}

const ws = mkdtempSync(join(tmpdir(), 'pengy-ws-'));
const script = [
  new AIMessage({
    content: "I'll plan this, then create a file. ",
    tool_calls: [
      {
        id: 'c1',
        name: 'write_todos',
        args: {
          todos: [
            { content: 'Write hello.txt', status: 'in_progress' },
            { content: 'Report', status: 'pending' }
          ]
        }
      }
    ]
  }),
  new AIMessage({
    content: 'Now running a command. ',
    tool_calls: [{ id: 'c2', name: 'execute', args: { command: 'echo hello > hello.txt && cat hello.txt' } }]
  }),
  new AIMessage({ content: 'Done: hello.txt contains "hello".' })
];
const svc = new AgentService({ resolveModel: () => new ScriptedModel(script) });
const opts = { threadId: 't1', workspace: ws, model: 'scripted:x' };
const log: AgentEvent[] = [];
const emit = (e: AgentEvent) => {
  log.push(e);
  const serialized = JSON.stringify(e);
  console.log(serialized.length > 170 ? `${serialized.slice(0, 170)}…` : serialized);
};

console.log('--- run 1 ---');
await svc.send(opts, 'Make hello.txt', emit);
const intr = log.find((e) => e.type === 'interrupt') as Extract<AgentEvent, { type: 'interrupt' }> | undefined;
console.log('interrupted:', !!intr, 'file exists before approval:', existsSync(join(ws, 'hello.txt')));
console.log('--- approve ---');
await svc.resume(opts, [{ type: 'approve' }], emit);
console.log('file after approval:', existsSync(join(ws, 'hello.txt')) ? readFileSync(join(ws, 'hello.txt'), 'utf8').trim() : 'MISSING');
