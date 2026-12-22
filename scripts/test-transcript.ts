// Run: npx tsx scripts/test-transcript.ts
import assert from 'node:assert/strict';
import { applyEvent, applyUser, emptyState, fromItems, pendingApproval, shouldShowInitialThinking } from '../src/shared/transcript';
import type { AgentEvent } from '../src/shared/events';
import { ThreadStore } from '../src/main/db';

const ok = (n: string) => console.log('PASS', n);
const fold = (evs: AgentEvent[], s = emptyState()) => evs.reduce(applyEvent, s);
const kinds = (s: any) => s.blocks.map((b: any) => b.kind).join(',');

const starting = applyUser(emptyState(), 'first question');
assert.equal(shouldShowInitialThinking(starting), true, 'show thinking immediately after sending');
assert.equal(shouldShowInitialThinking(fold([{ type: 'token', ns: [], text: 'answer' }], starting)), false, 'streamed text replaces the thinking row');
assert.equal(
  shouldShowInitialThinking(fold([{ type: 'tool_start', ns: [], call: { id: 'tool', name: 'ls', args: {} } }], starting)),
  false,
  'tool activity replaces the thinking row'
);
assert.equal(shouldShowInitialThinking(fold([{ type: 'compacting' }], starting)), false, 'the live compaction divider replaces the thinking row');
ok('shared thinking-row visibility');

let s = applyUser(emptyState(), 'hi');
s = fold(
  [
    { type: 'run_start', threadId: 't' },
    { type: 'token', ns: [], text: 'He' },
    { type: 'token', ns: [], text: 'llo' }
  ],
  s
);
assert.equal(kinds(s), 'user,text');
assert.equal((s.blocks[1] as any).text, 'Hello');
assert.equal(s.status, 'running');
ok('tokens stream into one block');
s = fold([{ type: 'token', ns: ['sub:1'], text: 'hidden' }], s);
assert.equal((s.blocks[1] as any).text, 'Hello');
ok('subagent tokens are not shown as chat text');
s = fold(
  [
    { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } },
    { type: 'token', ns: [], text: 'next' }
  ],
  s
);
assert.equal(kinds(s), 'user,text,tool,text');
assert.equal((s.blocks[1] as any).streaming, false);
ok('tool call splits text blocks');
s = fold([{ type: 'tool_end', ns: [], id: 'a', name: 'ls', output: 'x' }], s);
assert.equal((s.blocks[2] as any).state, 'done');
ok('tool_end completes the card');
const before = s.blocks.length;
s = fold([{ type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } }], s);
assert.equal(s.blocks.length, before);
ok('replayed tool_start after resume is deduped');
s = fold(
  [
    { type: 'todos', todos: [{ content: 'a', status: 'in_progress' }] },
    { type: 'tool_start', ns: [], call: { id: 'w', name: 'write_todos', args: {} } }
  ],
  s
);
assert.equal(s.blocks.filter((b) => b.kind === 'plan').length, 1);
assert.ok(!s.blocks.some((b) => b.kind === 'tool' && b.name === 'write_todos'));
ok('plan card, no write_todos tool card');
s = fold([{ type: 'todos', todos: [{ content: 'a', status: 'completed' }] }], s);
assert.equal(s.blocks.filter((b) => b.kind === 'plan').length, 1);
assert.equal((s.blocks.find((b) => b.kind === 'plan') as any).todos[0].status, 'completed');
ok('plan updates in place');
s = fold(
  [
    { type: 'tool_start', ns: [], call: { id: 'x', name: 'execute', args: { command: 'ls' } } },
    { type: 'interrupt', requests: [{ call: { id: 'x', name: 'execute', args: { command: 'ls' } }, allowed: ['approve'] }] },
    { type: 'run_end', threadId: 't', reason: 'interrupted' }
  ],
  s
);
assert.equal(s.status, 'approval');
assert.ok(pendingApproval(s));
assert.equal((s.blocks.find((b) => b.kind === 'tool' && b.callId === 'x') as any).state, 'waiting');
ok('interrupt -> approval status, tool waiting');
s = fold([{ type: 'decision', decisions: [{ type: 'approve' }] }], s);
assert.equal(s.status, 'running');
assert.equal(pendingApproval(s), undefined);
assert.equal((s.blocks.find((b) => b.kind === 'tool' && b.callId === 'x') as any).state, 'running');
ok('decision resolves approval');
s = fold([{ type: 'run_end', threadId: 't', reason: 'done' }], s);
assert.equal(s.status, 'idle');
ok('run_end done -> idle');
s = fold([{ type: 'error', message: 'boom' }], s);
assert.equal(s.status, 'error');
assert.equal(s.blocks.at(-1)!.kind, 'error');
ok('error block + status');
const frozen = JSON.stringify(s);
fold([{ type: 'token', ns: [], text: 'z' }], s);
assert.equal(JSON.stringify(s), frozen);
ok('reducer does not mutate input');
const r = fromItems([
  { kind: 'user', text: 'q', at: 1 },
  { kind: 'event', event: { type: 'run_start', threadId: 't' } },
  { kind: 'event', event: { type: 'tool_start', ns: [], call: { id: 'k', name: 'ls', args: {} } } }
]);
assert.equal(r.status, 'stopped');
assert.equal((r.blocks[1] as any).state, 'error');
ok('unfinished run reloads as stopped');
const switchModel: AgentEvent = { type: 'model_change', from: 'anthropic:claude-sonnet', to: 'openai:gpt-5' };
const switched = applyUser(applyEvent(emptyState(), switchModel), 'next question');
assert.equal(kinds(switched), 'model_change,user');
const restored = fromItems([
  { kind: 'event', event: switchModel },
  { kind: 'user', text: 'next question', at: 2 }
]);
assert.equal(kinds(restored), 'model_change,user');
assert.deepEqual(restored.blocks[0], { id: 1, kind: 'model_change', from: 'anthropic:claude-sonnet', to: 'openai:gpt-5' });
ok('model-change marker precedes the message and survives transcript replay');

const store = new ThreadStore(':memory:');
const thread = store.create(null, 'anthropic:claude-sonnet');
store.setModel(thread.id, 'openai:gpt-5');
store.appendEvent(thread.id, switchModel);
store.appendUser(thread.id, 'next question');
const saved = store.load(thread.id);
assert.equal(saved[0].kind, 'event');
assert.deepEqual(saved[0].kind === 'event' ? saved[0].event : null, switchModel);
assert.equal(saved[1].kind, 'user');
assert.equal(store.get(thread.id)?.model, 'openai:gpt-5');
store.close();
ok('model-change marker and latest model persist in the thread store');
let errRun = applyUser(emptyState(), 'go');
errRun = fold(
  [
    { type: 'run_start', threadId: 't' },
    { type: 'thought', ns: [], text: 'thinking' },
    { type: 'tool_start', ns: [], call: { id: 't1', name: 'task', args: {} } },
    { type: 'tool_start', ns: ['sub:1'], call: { id: 'st1', name: 'read', args: {} } },
    { type: 'error', message: 'OAuthError' }
  ],
  errRun
);
assert.equal(errRun.status, 'error');
assert.equal((errRun.blocks.find((b) => b.kind === 'thought') as any).streaming, false);
assert.equal((errRun.blocks.find((b) => b.kind === 'tool' && b.callId === 't1') as any).state, 'error');
assert.equal((errRun.subs?.['t1']?.blocks.find((b) => b.kind === 'tool' && b.callId === 'st1') as any).state, 'error');
ok('error halts running tools, sub-agent tools, and streaming blocks');
console.log('\nALL PASSED');
