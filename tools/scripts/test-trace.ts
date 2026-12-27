// Run: npx tsx tools/scripts/test-trace.ts — sub-agent work is kept apart from the conversation, linked to the right delegation.
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { z } from 'zod';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStores } from '../../tests/support/stores';
import { AgentService } from '@mempengy/core/agent/service';
import { applyEvent, emptyState, fromItems, findTask, type TState } from '@mempengy/shared/transcript';
import { groupBlocks } from '@mempengy/ui/groups';
import type { AgentEvent } from '@mempengy/shared/events';

let bad = 0;
const ok = (isPassing: boolean, label: string) => {
  console.log((isPassing ? 'ok   ' : 'FAIL ') + label);

  return isPassing || bad++;
};

// ---- a real run with two parallel delegations ----
let step = 0;

class Spy extends BaseChatModel {
  _llmType() {
    return 's';
  }

  bindTools() {
    return this;
  }

  private reply(messages: BaseMessage[]) {
    const sys = messages
      .filter((message) => message._getType?.() === 'system')
      .map((message) => String(typeof message.content === 'string' ? message.content : JSON.stringify(message.content)))
      .join('\n');
    if (sys.includes('research assistant')) {
      const human = messages
        .filter((message) => message._getType?.() === 'human')
        .map((message) => message.content)
        .join('|');
      if (messages[messages.length - 1]._getType?.() === 'tool') {
        return new AIMessage({ content: `REPORT for ${human}` });
      }

      return new AIMessage({ content: `looking into ${human}`, tool_calls: [{ id: `web-${human.slice(-1)}`, name: 'web_search', args: { query: human } }] });
    }

    if (step++ === 0) {
      return new AIMessage({
        content: 'go',
        tool_calls: ['A', 'B'].map((letter) => ({ id: `call${letter}`, name: 'task', args: { description: `Topic ${letter}`, subagent_type: 'researcher' } }))
      });
    }

    return new AIMessage({ content: 'all done' });
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    return { generations: [{ message: this.reply(messages), text: '' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    const reply = this.reply(messages);
    yield new ChatGenerationChunk({
      text: String(reply.content),
      message: new AIMessageChunk({
        content: reply.content as string,
        tool_call_chunks: (reply.tool_calls ?? []).map((call, i) => ({
          name: call.name,
          args: JSON.stringify(call.args),
          id: call.id,
          index: i,
          type: 'tool_call_chunk' as const
        }))
      })
    });
  }
}

const web = tool(async ({ query }: { query: string }) => `results for ${query}`, {
  name: 'web_search',
  description: 'search',
  schema: z.object({ query: z.string() })
});
const ws = mkdtempSync(join(tmpdir(), 'trace-'));
const svc = new AgentService({ resolveModel: () => new Spy({}), tools: () => [web] });
const evs: AgentEvent[] = [];
const { db, threads, transcripts } = openStores();
const tid = (await threads.create(null, 'x')).id;
await transcripts.appendUser(tid, 'go');
const writes: Promise<unknown>[] = [];
let live: TState = applyEvent(emptyState(), { type: 'run_start', threadId: 'T' });
await svc.send({ threadId: 'T', workspace: ws, model: 'x', permission: 'auto' }, 'go', (e) => {
  evs.push(e);
  writes.push(transcripts.appendEvent(tid, e));
  live = applyEvent(live, e);
});
await Promise.all(writes);

/** The fields a sub-agent's events carry, whichever kind they are. */
type SubEvent = { ns?: unknown[]; task?: string; text?: string; call?: { args?: { query?: string } } };
const subEvents = (evs as SubEvent[]).filter((e) => e.ns?.length);
ok(subEvents.length > 0 && subEvents.every((e) => e.task === 'callA' || e.task === 'callB'), 'every sub-agent event names the call that delegated it');
const callATrace = subEvents.filter((e) => e.task === 'callA').map((e) => (e.text ?? '') + (e.call?.args?.query ?? ''));
ok(callATrace.join('|').includes('Topic A') && !callATrace.join('|').includes('Topic B'), 'parallel delegations are not mixed up');

const check = (state: TState, where: string) => {
  const names = state.blocks.map((block) => (block.kind === 'tool' ? block.name : block.kind));
  ok(
    names.filter((name) => name === 'task').length === 2 && names.every((name) => ['user', 'text', 'task'].includes(name)),
    `${where}: the conversation holds the two delegations and no sub-agent tools (${names.join()})`
  );
  ok(!state.blocks.some((block) => block.kind === 'tool' && block.name === 'web_search'), `${where}: the sub-agents' tool calls are not in the conversation`);
  ok(!state.blocks.some((block) => block.kind === 'text' && /looking into|REPORT/.test(block.text)), `${where}: their text is not in the conversation`);
  const subA = state.subs?.callA,
    subB = state.subs?.callB;
  ok(!!subA && !!subB && subA !== subB, `${where}: each delegation has its own trace`);
  ok(
    subA!.blocks.some((block) => block.kind === 'tool' && block.name === 'web_search' && block.state === 'done' && block.output === 'results for Topic A'),
    `${where}: trace A has its search, finished, with its result`
  );
  ok(
    subA!.blocks.some((block) => block.kind === 'text' && block.text.includes('REPORT for Topic A')) &&
      !subA!.blocks.some((block) => JSON.stringify(block).includes('Topic B')),
    `${where}: trace A has only its own text`
  );
  ok(
    subB!.blocks.some((block) => block.kind === 'tool' && JSON.stringify(block.args).includes('Topic B')),
    `${where}: trace B has its own search`
  );
  const subTask = findTask(state, 'callB');
  ok(subTask?.state === 'done' && !!subTask.output?.includes('REPORT for Topic B'), `${where}: the delegation row finished with the sub-agent's report`);
  ok(
    groupBlocks(state.blocks).filter((i) => i.kind === 'block' && i.b.kind === 'tool' && i.b.name === 'task').length === 2,
    `${where}: each delegation is its own row`
  );
};

check(live, 'live');
check(fromItems(await transcripts.load(tid)), 'after reload');

// ---- reducer cases ----
const task = (id: string, desc = 'd') => ({ type: 'tool_start', ns: [], call: { id, name: 'task', args: { description: desc } } }) as AgentEvent;
let state = applyEvent(emptyState(), task('c1'));
state = applyEvent(state, { type: 'todos', ns: ['tools:x'], task: 'c1', todos: [{ content: 'inner step', status: 'pending' }] });
ok(
  !state.blocks.some((block) => block.kind === 'plan') && state.subs?.c1.blocks.some((block) => block.kind === 'plan'),
  "a sub-agent's plan does not replace the conversation's plan"
);
state = applyEvent(state, { type: 'thought', ns: ['tools:x'], task: 'c1', text: 'hmm' });
ok(
  state.subs?.c1.blocks.some((block) => block.kind === 'thought') && !state.blocks.some((block) => block.kind === 'thought'),
  "a sub-agent's reasoning goes to its trace"
);
// old saved events without a task id go to the delegation still running
let legacy = applyEvent(emptyState(), task('old'));
legacy = applyEvent(legacy, { type: 'token', ns: ['tools:z'], text: 'legacy words' });
ok(
  legacy.subs?.old.blocks.some((block) => block.kind === 'text' && block.text === 'legacy words'),
  'events saved before this change still find their delegation'
);
ok(
  applyEvent(emptyState(), { type: 'token', ns: ['tools:z'], text: 'orphan' }).blocks.length === 0,
  'an orphan sub-agent event is dropped, not shown in the conversation'
);
// a tool waiting for approval inside a sub-agent
let waiting = applyEvent(emptyState(), task('c2'));
waiting = applyEvent(waiting, { type: 'tool_start', ns: ['tools:q'], task: 'c2', call: { id: 'x1', name: 'execute', args: { command: 'ls' } } });
waiting = applyEvent(waiting, {
  type: 'interrupt',
  requests: [{ call: { id: 'x1', name: 'execute', args: { command: 'ls' } }, allowed: ['approve', 'reject'] }]
});
ok(
  waiting.status === 'approval' &&
    waiting.blocks.some((block) => block.kind === 'approval') &&
    waiting.subs?.c2.blocks.some((block) => block.kind === 'tool' && block.state === 'waiting'),
  'approval is asked in the conversation; the trace shows the tool waiting'
);
waiting = applyEvent(waiting, { type: 'decision', decisions: [{ type: 'approve' }] });
ok(
  waiting.subs?.c2.blocks.some((block) => block.kind === 'tool' && block.state === 'running'),
  'after the decision the trace shows it running again'
);
waiting = applyEvent(waiting, { type: 'run_end', threadId: 'T', reason: 'stopped' });
ok(
  waiting.subs?.c2.blocks.some((block) => block.kind === 'tool' && block.state === 'stopped') && findTask(waiting, 'c2')?.state === 'stopped',
  'a stopped run marks the unfinished work in the trace'
);
// a replayed start does not duplicate
let replayed = applyEvent(emptyState(), task('c3'));
const inner = { type: 'tool_start', ns: ['tools:r'], task: 'c3', call: { id: 'i1', name: 'read_file', args: {} } } as AgentEvent;
replayed = applyEvent(applyEvent(replayed, inner), inner);
ok(replayed.subs?.c3.blocks.filter((block) => block.kind === 'tool').length === 1, 'a replayed call is not shown twice');
// nested delegation: a sub-agent delegating again
let nested = applyEvent(emptyState(), task('outer'));
nested = applyEvent(nested, { type: 'tool_start', ns: ['tools:o'], task: 'outer', call: { id: 'inner', name: 'task', args: { description: 'deeper' } } });
nested = applyEvent(nested, { type: 'token', ns: ['tools:o', 'tools:i'], task: 'inner', text: 'deep text' });
ok(
  findTask(nested, 'inner')?.args.description === 'deeper' &&
    nested.subs?.inner.blocks.some((block) => block.kind === 'text') &&
    !nested.blocks.some((block) => block.kind === 'text'),
  'a delegation inside a trace can be opened too'
);
db.close();
process.exit(bad ? 1 : 0);
