// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, applyUser, emptyState, fromItems, shouldShowInitialThinking, thinkingStartedAt, type TState } from '@mempengy/shared/transcript';
import type { AgentEvent } from '@mempengy/shared/events';
import type { ThreadItem } from '@mempengy/shared/ipc';

const fold = (evs: AgentEvent[], state: TState = emptyState(), at = 0) => evs.reduce((acc, e) => applyEvent(acc, e, at), state);
const thought = (text: string): AgentEvent => ({ type: 'thought', ns: [], text });

test('the same events fold to the same state, whatever the wall clock says', () => {
  const evs: AgentEvent[] = [
    { type: 'run_start', threadId: 't' },
    thought('hmm'),
    { type: 'token', ns: [], text: 'hi' },
    { type: 'run_end', threadId: 't', reason: 'done' }
  ];
  const first = evs.reduce((state, e, i) => applyEvent(state, e, 1000 + i * 10), emptyState());
  const second = evs.reduce((state, e, i) => applyEvent(state, e, 1000 + i * 10), emptyState());
  assert.deepEqual(first, second);
});

test('a thought lasts from its first event to the one that closes it, not until "now"', () => {
  let state = applyEvent(emptyState(), thought('a'), 1000);
  state = applyEvent(state, { type: 'token', ns: [], text: 'answer' }, 3500);
  const found = state.blocks.find((block) => block.kind === 'thought');
  assert.ok(found?.kind === 'thought');
  assert.equal(found.startedAt, 1000);
  assert.equal(found.ms, 2500);
});

test('replaying persisted items gives the same thought duration after a reload', () => {
  const items: ThreadItem[] = [
    { kind: 'user', text: 'q', at: 900 },
    { kind: 'event', event: thought('a'), at: 1000 },
    { kind: 'event', event: { type: 'token', ns: [], text: 'x' }, at: 4000 },
    { kind: 'event', event: { type: 'run_end', threadId: 't', reason: 'done' }, at: 4100 }
  ];
  const found = fromItems(items).blocks.find((block) => block.kind === 'thought');
  assert.ok(found?.kind === 'thought');
  assert.equal(found.ms, 3000);
});

test('a snapshot taken mid-run plus the later events equals folding everything', () => {
  const evs: AgentEvent[] = [
    { type: 'run_start', threadId: 't' },
    thought('plan'),
    { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } },
    { type: 'tool_end', ns: [], id: 'a', name: 'ls', output: 'x' },
    { type: 'token', ns: [], text: 'done' }
  ];
  const wire = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value)); // what survives IPC
  const whole = wire(fold(evs, applyUser(emptyState(), 'q', undefined, 0)));
  for (let cut = 0; cut <= evs.length; cut++) {
    const snapshot = wire(fold(evs.slice(0, cut), applyUser(emptyState(), 'q', undefined, 0)));
    assert.deepEqual(wire(fold(evs.slice(cut), snapshot)), whole, `cut at ${cut}`);
  }
});

test('a run that never ended (app quit mid-run) reads as stopped, not running', () => {
  const state = fromItems([
    { kind: 'user', text: 'q', at: 1 },
    { kind: 'event', event: { type: 'run_start', threadId: 't' }, at: 2 },
    { kind: 'event', event: { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } }, at: 3 }
  ]);
  assert.equal(state.status, 'stopped');
  assert.equal(
    state.blocks.find((block) => block.kind === 'tool')?.kind === 'tool' && (state.blocks.find((block) => block.kind === 'tool') as { state: string }).state,
    'stopped'
  );
});

test('shouldShowInitialThinking shows after finished text or artifact_create, but hides during streaming text or active group', () => {
  const start = applyUser(emptyState(), 'q', undefined, 100);
  assert.equal(shouldShowInitialThinking(start), true);

  const streaming = applyEvent(start, { type: 'token', ns: [], text: 'Working...' }, 200);
  assert.equal(shouldShowInitialThinking(streaming), false);

  const finishedText: TState = {
    ...streaming,
    blocks: streaming.blocks.map((block) => (block.kind === 'text' ? { ...block, streaming: false } : block))
  };
  assert.equal(shouldShowInitialThinking(finishedText), true);

  const withGroup = fold(
    [
      thought('hmm'),
      { type: 'tool_start', ns: [], call: { id: 't1', name: 'read_file', args: {} } },
      { type: 'tool_end', ns: [], id: 't1', name: 'read_file', output: 'ok' }
    ],
    finishedText
  );
  assert.equal(shouldShowInitialThinking(withGroup), false);

  const afterArtifactCreate = fold(
    [
      { type: 'tool_start', ns: [], call: { id: 'a1', name: 'artifact_create', args: {} } },
      { type: 'tool_end', ns: [], id: 'a1', name: 'artifact_create', output: 'ok' }
    ],
    finishedText
  );
  assert.equal(shouldShowInitialThinking(afterArtifactCreate), true);

  const loneStreamingThought = applyEvent(finishedText, thought('hmm'), 300);
  assert.equal(shouldShowInitialThinking(loneStreamingThought), false);
  const loneFinishedThought: TState = {
    ...loneStreamingThought,
    blocks: loneStreamingThought.blocks.map((block) => (block.kind === 'thought' ? { ...block, streaming: false, ms: 500 } : block))
  };
  assert.equal(shouldShowInitialThinking(loneFinishedThought), false);

  const loneFinishedTool = fold(
    [
      { type: 'tool_start', ns: [], call: { id: 'r1', name: 'read_file', args: {} } },
      { type: 'tool_end', ns: [], id: 'r1', name: 'read_file', output: 'ok' }
    ],
    finishedText
  );
  assert.equal(shouldShowInitialThinking(loneFinishedTool), false);
});

test('compacting shows a live compacted divider immediately, ignores leading whitespace, and cleans up if unfinalized', () => {
  let state = applyEvent(emptyState(), { type: 'run_start', threadId: 't' }, 100);
  state = applyEvent(state, { type: 'compacting' }, 110);
  const initial = state.blocks.filter((block) => block.kind === 'compacted');
  assert.equal(initial.length, 1);
  assert.equal(initial[0].kind === 'compacted' && initial[0].streaming, true);
  assert.equal(initial[0].kind === 'compacted' && initial[0].startedAt, 110);
  assert.equal(initial[0].kind === 'compacted' && initial[0].summary, undefined);
  assert.equal(shouldShowInitialThinking(state), false);

  // Leading whitespace does not populate summary until real text arrives.
  state = applyEvent(state, { type: 'summary_token', text: '\n\n  ' }, 120);
  assert.equal(state.blocks[0].kind === 'compacted' && state.blocks[0].summary, undefined);

  state = applyEvent(state, { type: 'summary_token', text: 'Summary starts' }, 200);
  state = applyEvent(state, { type: 'summary_token', text: ' here' }, 210);
  const compacted = state.blocks.filter((block) => block.kind === 'compacted');
  assert.equal(compacted.length, 1);
  assert.equal(compacted[0].kind === 'compacted' && compacted[0].summary, 'Summary starts here');

  // If compaction ends or errors without ever finalizing, the placeholder divider is removed.
  const stopped = applyEvent(state, { type: 'run_end', threadId: 't', reason: 'stopped' }, 300);
  assert.equal(
    stopped.blocks.some((block) => block.kind === 'compacted'),
    false
  );
  const errored = applyEvent(state, { type: 'error', message: 'boom' }, 300);
  assert.equal(
    errored.blocks.some((block) => block.kind === 'compacted'),
    false
  );
});

test('a thought arriving between summary_token and compacted does not duplicate the compacted block', () => {
  let state = applyUser(emptyState(), 'q', undefined, 100);
  state = applyEvent(state, { type: 'run_start', threadId: 't' }, 110);
  state = applyEvent(state, { type: 'summary_token', text: 'partial ' }, 200);
  state = applyEvent(state, thought('replying...'), 300);
  state = applyEvent(state, { type: 'compacted', summary: 'final summary' }, 400);

  const compacted = state.blocks.filter((block) => block.kind === 'compacted');
  assert.equal(compacted.length, 1);
  assert.equal(compacted[0].kind === 'compacted' && compacted[0].summary, 'final summary');
  assert.equal(compacted[0].kind === 'compacted' && compacted[0].streaming, false);

  // A second compaction later in the conversation still produces its own block.
  state = applyEvent(state, { type: 'compacted', summary: 'second summary' }, 900);
  const compacted2 = state.blocks.filter((block) => block.kind === 'compacted');
  assert.equal(compacted2.length, 2);
  assert.equal(compacted2[1].kind === 'compacted' && compacted2[1].summary, 'second summary');
});

test('thinkingStartedAt anchors to compaction start or run start instead of an old user message', () => {
  const oldUser = applyUser(emptyState(), 'old question', undefined, 1_000);
  let state = applyEvent(oldUser, { type: 'run_end', threadId: 't', reason: 'done' }, 2_000);
  assert.equal(thinkingStartedAt(state), 1_000);

  // Manual compaction starts 7001s later with no new user message.
  const compactAt = 7_002_000;
  state = applyEvent(state, { type: 'compacting' }, compactAt);
  assert.equal(thinkingStartedAt(state), compactAt);

  state = applyEvent(state, { type: 'run_start', threadId: 't' }, compactAt + 50);
  assert.equal(thinkingStartedAt(state), compactAt);

  // After compaction finishes, the run is still anchored to runStartedAt, not the old user message.
  state = applyEvent(state, { type: 'compacted', summary: 'done' }, compactAt + 3_000);
  assert.equal(thinkingStartedAt(state), compactAt + 50);

  // Once the run ends, transient run timestamps are cleared.
  state = applyEvent(state, { type: 'run_end', threadId: 't', reason: 'done' }, compactAt + 4_000);
  assert.equal(state.compactingAt, undefined);
  assert.equal(state.runStartedAt, undefined);
  assert.equal(thinkingStartedAt(state), 1_000);
});

test('a quiet user message (the user speaking to huddle experts) is in the chat but does not make it run', () => {
  const quiet = applyUser(emptyState(), '@Critic is it fair?', undefined, 0, true);
  assert.equal(quiet.status, 'idle');
  assert.deepEqual(
    quiet.blocks.map((block) => block.kind),
    ['user']
  );
  assert.equal(applyUser(emptyState(), 'hello', undefined, 0).status, 'running');
  // And after a reload from saved items it still reads idle.
  assert.equal(fromItems([{ kind: 'user', text: '@Critic hi', quiet: true, at: 0 }]).status, 'idle');
});

test('reloading hides an initial model selection and preserves a later switch', () => {
  const state = fromItems([
    { kind: 'event', event: { type: 'model_change', from: 'p:old', to: 'p:first' }, at: 1 },
    { kind: 'user', text: 'Hello', at: 2 },
    { kind: 'event', event: { type: 'model_change', from: 'p:first', to: 'p:next' }, at: 3 },
    { kind: 'user', text: 'Next', at: 4 }
  ]);
  assert.deepEqual(
    state.blocks.map((block) => block.kind),
    ['user', 'model_change', 'user']
  );
});

test('what a sub-agent was told and what it runs on are kept in its own trace, and survive a reload', () => {
  const events: AgentEvent[] = [
    { type: 'tool_start', ns: [], call: { id: 'a', name: 'task', args: {} } },
    { type: 'sub_model', task: 'a', model: 'p:small' },
    { type: 'token', ns: ['tools:x'], task: 'a', text: 'Looking.' },
    { type: 'sub_message', task: 'a', text: 'Skip the tests' },
    { type: 'token', ns: ['tools:x'], task: 'a', text: 'Skipping.' }
  ];
  const state = fromItems(events.map((event) => ({ kind: 'event' as const, event, at: 1 })));

  assert.deepEqual(state, fold(events, emptyState(), 1));
  assert.equal(state.subs?.a.model, 'p:small');
  assert.deepEqual(
    state.subs?.a.blocks.map((block) => block.kind),
    ['text', 'user', 'text']
  );
  assert.deepEqual(
    state.blocks.map((block) => block.kind),
    ['tool']
  );
});

test('a thought ends when the model starts to write a call, not when the call runs', () => {
  let state = applyEvent(emptyState(), thought('a'), 1000);
  state = applyEvent(state, { type: 'thought_end', ns: [] }, 3000);
  state = applyEvent(state, { type: 'tool_start', ns: [], call: { id: 'c', name: 'bash', args: {} } }, 9000);
  const found = state.blocks[0];
  assert.ok(found.kind === 'thought');
  assert.equal(found.streaming, false);
  assert.equal(found.ms, 2000);
});

test('a call records when it ran and how long it waited for approval, without changing the state before', () => {
  const call = { id: 'c', name: 'bash', args: {} };
  const asked = applyEvent(
    applyEvent(emptyState(), { type: 'tool_start', ns: [], call }, 100),
    { type: 'interrupt', requests: [{ call, allowed: ['approve'] }] },
    200
  );
  const approved = applyEvent(asked, { type: 'decision', decisions: [{ type: 'approve' }] }, 700);
  const ended = applyEvent(approved, { type: 'tool_end', ns: [], id: 'c', name: 'bash', output: 'ok' }, 900);
  const toolOf = (state: TState) => state.blocks.find((block) => block.kind === 'tool');
  const done = toolOf(ended);
  assert.ok(done?.kind === 'tool');
  assert.deepEqual([done.startedAt, done.endedAt, done.wait], [100, 900, { from: 200, to: 700 }]);
  const before = toolOf(asked);
  assert.deepEqual(before?.kind === 'tool' && before.wait, { from: 200 });
});

test('a call the user stopped is stopped; one cut off by an error failed', () => {
  const running = applyEvent(emptyState(), { type: 'tool_start', ns: [], call: { id: 'c', name: 'bash', args: {} } }, 100);
  const stateAfter = (event: AgentEvent) => {
    const found = applyEvent(running, event, 200).blocks[0];

    return found.kind === 'tool' ? found.state : undefined;
  };

  assert.equal(stateAfter({ type: 'run_end', threadId: 't', reason: 'stopped' }), 'stopped');
  assert.equal(stateAfter({ type: 'error', message: 'boom' }), 'error');
});

test('a sub-agent keeps its own context usage, apart from the chat’s', () => {
  const state = applyEvent(applyEvent(emptyState(), { type: 'usage', input: 10, limit: 100 }, 1), { type: 'sub_usage', task: 'a', input: 7, limit: 50 }, 2);

  assert.deepEqual(state.usage, { input: 10, limit: 100 });
  assert.deepEqual(state.subs?.a.usage, { input: 7, limit: 50 });
});

test('stopping a run drops the summary a sub-agent was still writing', () => {
  const events: AgentEvent[] = [
    { type: 'tool_start', ns: [], call: { id: 'delegate', name: 'task', args: {} } },
    { type: 'summary_token', text: 'So far', ns: ['tools:1'], task: 'delegate' },
    { type: 'run_end', threadId: 'thread', reason: 'stopped' }
  ];
  const writing = events.slice(0, 2).reduce((state, event) => applyEvent(state, event, 1), emptyState());
  assert.equal(writing.subs?.delegate.compacting, true);
  assert.equal(writing.compacting, undefined);
  const stopped = applyEvent(writing, events[2], 2);
  assert.equal(stopped.subs?.delegate.compacting, false);
  assert.deepEqual(stopped.subs?.delegate.blocks, []);
});

test('a token copies only the block it adds to: the others stay the same objects, and the state before is unchanged', () => {
  const started = fold([{ type: 'run_start', threadId: 't' }], applyUser(emptyState(), 'hello', undefined, 0));
  const before = fold([{ type: 'token', ns: [], text: 'Hi' }], started);
  const beforeText = before.blocks[1];
  const after = applyEvent(before, { type: 'token', ns: [], text: ' there' }, 0);

  assert.equal(after.blocks[0], before.blocks[0]);
  assert.notEqual(after.blocks[1], beforeText);
  assert.ok(beforeText.kind === 'text' && beforeText.text === 'Hi');
  assert.ok(after.blocks[1].kind === 'text' && after.blocks[1].text === 'Hi there');
});

test('ending a run copies the blocks it closes and keeps the finished ones', () => {
  const running = fold(
    [
      { type: 'run_start', threadId: 't' },
      { type: 'token', ns: [], text: 'Done.' }
    ],
    applyUser(emptyState(), 'hello', undefined, 0)
  );
  const ended = applyEvent(running, { type: 'run_end', threadId: 't', reason: 'done' }, 0);

  assert.equal(ended.blocks[0], running.blocks[0]);
  assert.ok(running.blocks[1].kind === 'text' && running.blocks[1].streaming);
  assert.ok(ended.blocks[1].kind === 'text' && !ended.blocks[1].streaming);
});
