// Run: npx tsx tools/scripts/test-transcript.ts
import assert from 'node:assert/strict';
import { applyEvent, applyUser, emptyState, fromItems, pendingApproval, shouldShowInitialThinking, type Block, type TState } from '@mempengy/shared/transcript';
import type { AgentEvent } from '@mempengy/shared/events';
import { openStores } from '../../tests/support/stores';

type TextBlock = Extract<Block, { kind: 'text' }>;
type ToolBlock = Extract<Block, { kind: 'tool' }>;
type PlanBlock = Extract<Block, { kind: 'plan' }>;
type ThoughtBlock = Extract<Block, { kind: 'thought' }>;
const ok = (label: string) => console.log('PASS', label);
const fold = (evs: AgentEvent[], initial = emptyState()) => evs.reduce(applyEvent, initial);
const kinds = (state: TState) => state.blocks.map((block) => block.kind).join(',');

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

let state = applyUser(emptyState(), 'hi');
state = fold(
  [
    { type: 'run_start', threadId: 't' },
    { type: 'token', ns: [], text: 'He' },
    { type: 'token', ns: [], text: 'llo' }
  ],
  state
);
assert.equal(kinds(state), 'user,text');
assert.equal((state.blocks[1] as TextBlock).text, 'Hello');
assert.equal(state.status, 'running');
ok('tokens stream into one block');
state = fold([{ type: 'token', ns: ['sub:1'], text: 'hidden' }], state);
assert.equal((state.blocks[1] as TextBlock).text, 'Hello');
ok('subagent tokens are not shown as chat text');
state = fold(
  [
    { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } },
    { type: 'token', ns: [], text: 'next' }
  ],
  state
);
assert.equal(kinds(state), 'user,text,tool,text');
assert.equal((state.blocks[1] as TextBlock).streaming, false);
ok('tool call splits text blocks');
state = fold([{ type: 'tool_end', ns: [], id: 'a', name: 'ls', output: 'x' }], state);
assert.equal((state.blocks[2] as ToolBlock).state, 'done');
ok('tool_end completes the card');
const before = state.blocks.length;
state = fold([{ type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } }], state);
assert.equal(state.blocks.length, before);
ok('replayed tool_start after resume is deduped');
state = fold(
  [
    { type: 'todos', todos: [{ content: 'a', status: 'in_progress' }] },
    { type: 'tool_start', ns: [], call: { id: 'w', name: 'write_todos', args: {} } }
  ],
  state
);
assert.equal(state.blocks.filter((block) => block.kind === 'plan').length, 1);
assert.ok(!state.blocks.some((block) => block.kind === 'tool' && block.name === 'write_todos'));
ok('plan card, no write_todos tool card');
state = fold([{ type: 'todos', todos: [{ content: 'a', status: 'completed' }] }], state);
assert.equal(state.blocks.filter((block) => block.kind === 'plan').length, 1);
assert.equal((state.blocks.find((block) => block.kind === 'plan') as PlanBlock).todos[0].status, 'completed');
ok('plan updates in place');
state = fold(
  [
    { type: 'tool_start', ns: [], call: { id: 'x', name: 'execute', args: { command: 'ls' } } },
    { type: 'interrupt', requests: [{ call: { id: 'x', name: 'execute', args: { command: 'ls' } }, allowed: ['approve'] }] },
    { type: 'run_end', threadId: 't', reason: 'interrupted' }
  ],
  state
);
assert.equal(state.status, 'approval');
assert.ok(pendingApproval(state));
assert.equal((state.blocks.find((block) => block.kind === 'tool' && block.callId === 'x') as ToolBlock).state, 'waiting');
ok('interrupt -> approval status, tool waiting');
state = fold([{ type: 'decision', decisions: [{ type: 'approve' }] }], state);
assert.equal(state.status, 'running');
assert.equal(pendingApproval(state), undefined);
assert.equal((state.blocks.find((block) => block.kind === 'tool' && block.callId === 'x') as ToolBlock).state, 'running');
ok('decision resolves approval');
state = fold([{ type: 'run_end', threadId: 't', reason: 'done' }], state);
assert.equal(state.status, 'idle');
ok('run_end done -> idle');
state = fold([{ type: 'error', message: 'boom' }], state);
assert.equal(state.status, 'error');
assert.equal(state.blocks.at(-1)!.kind, 'error');
ok('error block + status');
const frozen = JSON.stringify(state);
fold([{ type: 'token', ns: [], text: 'z' }], state);
assert.equal(JSON.stringify(state), frozen);
ok('reducer does not mutate input');
const replayed = fromItems([
  { kind: 'user', text: 'q', at: 1 },
  { kind: 'event', event: { type: 'run_start', threadId: 't' } },
  { kind: 'event', event: { type: 'tool_start', ns: [], call: { id: 'k', name: 'ls', args: {} } } }
]);
assert.equal(replayed.status, 'stopped');
assert.equal((replayed.blocks[1] as ToolBlock).state, 'stopped');
ok('unfinished run reloads as stopped');
const switchModel: AgentEvent = { type: 'model_change', from: 'anthropic:claude-sonnet', to: 'openai:gpt-5' };
const switched = applyUser(applyEvent(applyUser(emptyState(), 'first question'), switchModel), 'next question');
assert.equal(kinds(switched), 'user,model_change,user');
const restored = fromItems([
  { kind: 'user', text: 'first question', at: 1 },
  { kind: 'event', event: switchModel },
  { kind: 'user', text: 'next question', at: 2 }
]);
assert.equal(kinds(restored), 'user,model_change,user');
assert.deepEqual(restored.blocks[1], { id: 2, kind: 'model_change', from: 'anthropic:claude-sonnet', to: 'openai:gpt-5' });
ok('model-change marker precedes the message and survives transcript replay');

const { db, threads: store, transcripts } = openStores();
const thread = await store.create(null, 'anthropic:claude-sonnet');
await store.setModel(thread.id, 'openai:gpt-5');
await transcripts.appendEvent(thread.id, switchModel);
await transcripts.appendUser(thread.id, 'next question');
const saved = await transcripts.load(thread.id);
assert.equal(saved[0].kind, 'event');
assert.deepEqual(saved[0].kind === 'event' ? saved[0].event : null, switchModel);
assert.equal(saved[1].kind, 'user');
assert.equal((await store.get(thread.id))?.model, 'openai:gpt-5');
db.close();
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
assert.equal((errRun.blocks.find((block) => block.kind === 'thought') as ThoughtBlock).streaming, false);
assert.equal((errRun.blocks.find((block) => block.kind === 'tool' && block.callId === 't1') as ToolBlock).state, 'error');
assert.equal((errRun.subs?.['t1']?.blocks.find((block) => block.kind === 'tool' && block.callId === 'st1') as ToolBlock).state, 'error');
ok('error halts running tools, sub-agent tools, and streaming blocks');
console.log('\nALL PASSED');
