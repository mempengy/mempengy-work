// Run: npx tsx scripts/test-trace.ts — sub-agent work is kept apart from the conversation, linked to the right delegation.
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { z } from 'zod';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ThreadStore } from '../src/main/db';
import { AgentService } from '../src/main/agent/service';
import { applyEvent, emptyState, fromItems, findTask, type TState } from '../src/shared/transcript';
import { groupBlocks } from '../src/renderer/src/groups';
import type { AgentEvent } from '../src/shared/events';

let bad = 0;
const ok = (c: boolean, m: string) => {
  console.log((c ? 'ok   ' : 'FAIL ') + m);

  return c || bad++;
};

// ---- a real run with two parallel delegations ----
let step = 0;

class Spy extends BaseChatModel {
  _llmType() {
    return 's';
  }

  bindTools() {
    return this as any;
  }

  private reply(m: any[]) {
    const sys = m
      .filter((x) => x._getType?.() === 'system')
      .map((x) => String(typeof x.content === 'string' ? x.content : JSON.stringify(x.content)))
      .join('\n');
    if (sys.includes('research assistant')) {
      const human = m
        .filter((x) => x._getType?.() === 'human')
        .map((x) => x.content)
        .join('|');
      if (m[m.length - 1]._getType?.() === 'tool') {
        return new AIMessage({ content: `REPORT for ${human}` });
      }

      return new AIMessage({ content: `looking into ${human}`, tool_calls: [{ id: `web-${human.slice(-1)}`, name: 'web_search', args: { query: human } }] });
    }

    if (step++ === 0) {
      return new AIMessage({
        content: 'go',
        tool_calls: ['A', 'B'].map((x) => ({ id: `call${x}`, name: 'task', args: { description: `Topic ${x}`, subagent_type: 'researcher' } }))
      });
    }

    return new AIMessage({ content: 'all done' });
  }

  async _generate(m: any[]): Promise<any> {
    return { generations: [{ message: this.reply(m), text: '' }] };
  }

  async *_streamResponseChunks(m: any[]): AsyncGenerator<ChatGenerationChunk> {
    const r = this.reply(m);
    yield new ChatGenerationChunk({
      text: String(r.content),
      message: new AIMessageChunk({
        content: r.content as string,
        tool_call_chunks: (r.tool_calls ?? []).map((c: any, i: number) => ({
          name: c.name,
          args: JSON.stringify(c.args),
          id: c.id,
          index: i,
          type: 'tool_call_chunk' as const
        }))
      })
    });
  }
}

const web = tool(async ({ query }: any) => `results for ${query}`, { name: 'web_search', description: 'search', schema: z.object({ query: z.string() }) });
const ws = mkdtempSync(join(tmpdir(), 'trace-'));
const svc = new AgentService({ resolveModel: () => new Spy({}) as any, tools: () => [web] });
const evs: AgentEvent[] = [];
const db = new ThreadStore(':memory:');
const tid = db.create(null, 'x').id;
db.appendUser(tid, 'go');
let live: TState = applyEvent(emptyState(), { type: 'run_start', threadId: 'T' });
await svc.send({ threadId: 'T', workspace: ws, model: 'x', permission: 'auto' }, 'go', (e) => {
  evs.push(e);
  db.appendEvent(tid, e);
  live = applyEvent(live, e);
});

const subEvents = evs.filter((e: any) => e.ns?.length);
ok(subEvents.length > 0 && subEvents.every((e: any) => e.task === 'callA' || e.task === 'callB'), 'every sub-agent event names the call that delegated it');
const a = subEvents.filter((e: any) => e.task === 'callA').map((e: any) => (e.text ?? '') + (e.call?.args?.query ?? ''));
ok(a.join('|').includes('Topic A') && !a.join('|').includes('Topic B'), 'parallel delegations are not mixed up');

const check = (s: TState, where: string) => {
  const names = s.blocks.map((b) => (b.kind === 'tool' ? b.name : b.kind));
  ok(
    names.filter((n) => n === 'task').length === 2 && names.every((n) => ['user', 'text', 'task'].includes(n)),
    `${where}: the conversation holds the two delegations and no sub-agent tools (${names.join()})`
  );
  ok(!s.blocks.some((b) => b.kind === 'tool' && b.name === 'web_search'), `${where}: the sub-agents' tool calls are not in the conversation`);
  ok(!s.blocks.some((b) => b.kind === 'text' && /looking into|REPORT/.test(b.text)), `${where}: their text is not in the conversation`);
  const subA = s.subs?.callA,
    subB = s.subs?.callB;
  ok(!!subA && !!subB && subA !== subB, `${where}: each delegation has its own trace`);
  ok(
    subA!.blocks.some((b) => b.kind === 'tool' && b.name === 'web_search' && b.state === 'done' && b.output === 'results for Topic A'),
    `${where}: trace A has its search, finished, with its result`
  );
  ok(
    subA!.blocks.some((b) => b.kind === 'text' && b.text.includes('REPORT for Topic A')) && !subA!.blocks.some((b) => JSON.stringify(b).includes('Topic B')),
    `${where}: trace A has only its own text`
  );
  ok(
    subB!.blocks.some((b) => b.kind === 'tool' && JSON.stringify(b.args).includes('Topic B')),
    `${where}: trace B has its own search`
  );
  const t = findTask(s, 'callB');
  ok(t?.state === 'done' && !!t.output?.includes('REPORT for Topic B'), `${where}: the delegation row finished with the sub-agent's report`);
  ok(
    groupBlocks(s.blocks).filter((i) => i.kind === 'block' && i.b.kind === 'tool' && i.b.name === 'task').length === 2,
    `${where}: each delegation is its own row`
  );
};

check(live, 'live');
check(fromItems(db.load(tid)), 'after reload');

// ---- reducer cases ----
const task = (id: string, desc = 'd') => ({ type: 'tool_start', ns: [], call: { id, name: 'task', args: { description: desc } } }) as AgentEvent;
let s = applyEvent(emptyState(), task('c1'));
s = applyEvent(s, { type: 'todos', ns: ['tools:x'], task: 'c1', todos: [{ content: 'inner step', status: 'pending' }] });
ok(!s.blocks.some((b) => b.kind === 'plan') && s.subs?.c1.blocks.some((b) => b.kind === 'plan'), "a sub-agent's plan does not replace the conversation's plan");
s = applyEvent(s, { type: 'thought', ns: ['tools:x'], task: 'c1', text: 'hmm' });
ok(s.subs?.c1.blocks.some((b) => b.kind === 'thought') && !s.blocks.some((b) => b.kind === 'thought'), "a sub-agent's reasoning goes to its trace");
// old saved events without a task id go to the delegation still running
let o = applyEvent(emptyState(), task('old'));
o = applyEvent(o, { type: 'token', ns: ['tools:z'], text: 'legacy words' });
ok(
  o.subs?.old.blocks.some((b) => b.kind === 'text' && b.text === 'legacy words'),
  'events saved before this change still find their delegation'
);
ok(
  applyEvent(emptyState(), { type: 'token', ns: ['tools:z'], text: 'orphan' }).blocks.length === 0,
  'an orphan sub-agent event is dropped, not shown in the conversation'
);
// a tool waiting for approval inside a sub-agent
let w = applyEvent(emptyState(), task('c2'));
w = applyEvent(w, { type: 'tool_start', ns: ['tools:q'], task: 'c2', call: { id: 'x1', name: 'execute', args: { command: 'ls' } } });
w = applyEvent(w, { type: 'interrupt', requests: [{ call: { id: 'x1', name: 'execute', args: { command: 'ls' } }, allowed: ['approve', 'reject'] }] });
ok(
  w.status === 'approval' && w.blocks.some((b) => b.kind === 'approval') && w.subs?.c2.blocks.some((b) => b.kind === 'tool' && b.state === 'waiting'),
  'approval is asked in the conversation; the trace shows the tool waiting'
);
w = applyEvent(w, { type: 'decision', decisions: [{ type: 'approve' }] });
ok(
  w.subs?.c2.blocks.some((b) => b.kind === 'tool' && b.state === 'running'),
  'after the decision the trace shows it running again'
);
w = applyEvent(w, { type: 'run_end', threadId: 'T', reason: 'stopped' });
ok(
  w.subs?.c2.blocks.some((b) => b.kind === 'tool' && b.state === 'error') && findTask(w, 'c2')?.state === 'error',
  'a stopped run marks the unfinished work in the trace'
);
// a replayed start does not duplicate
let r = applyEvent(emptyState(), task('c3'));
const inner = { type: 'tool_start', ns: ['tools:r'], task: 'c3', call: { id: 'i1', name: 'read_file', args: {} } } as AgentEvent;
r = applyEvent(applyEvent(r, inner), inner);
ok(r.subs?.c3.blocks.filter((b) => b.kind === 'tool').length === 1, 'a replayed call is not shown twice');
// nested delegation: a sub-agent delegating again
let n = applyEvent(emptyState(), task('outer'));
n = applyEvent(n, { type: 'tool_start', ns: ['tools:o'], task: 'outer', call: { id: 'inner', name: 'task', args: { description: 'deeper' } } });
n = applyEvent(n, { type: 'token', ns: ['tools:o', 'tools:i'], task: 'inner', text: 'deep text' });
ok(
  findTask(n, 'inner')?.args.description === 'deeper' && n.subs?.inner.blocks.some((b) => b.kind === 'text') && !n.blocks.some((b) => b.kind === 'text'),
  'a delegation inside a trace can be opened too'
);
db.close();
process.exit(bad ? 1 : 0);
