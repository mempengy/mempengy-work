// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, applyUser, emptyState, fromItems, shouldShowInitialThinking, thinkingStartedAt, type TState } from '../../src/shared/transcript';
import type { AgentEvent } from '../../src/shared/events';
import type { ThreadItem } from '../../src/shared/ipc';

const fold = (evs: AgentEvent[], s: TState = emptyState(), at = 0) => evs.reduce((acc, e) => applyEvent(acc, e, at), s);
const thought = (text: string): AgentEvent => ({ type: 'thought', ns: [], text });

test('the same events fold to the same state, whatever the wall clock says', () => {
  const evs: AgentEvent[] = [
    { type: 'run_start', threadId: 't' },
    thought('hmm'),
    { type: 'token', ns: [], text: 'hi' },
    { type: 'run_end', threadId: 't', reason: 'done' }
  ];
  const a = evs.reduce((s, e, i) => applyEvent(s, e, 1000 + i * 10), emptyState());
  const b = evs.reduce((s, e, i) => applyEvent(s, e, 1000 + i * 10), emptyState());
  assert.deepEqual(a, b);
});

test('a thought lasts from its first event to the one that closes it, not until "now"', () => {
  let s = applyEvent(emptyState(), thought('a'), 1000);
  s = applyEvent(s, { type: 'token', ns: [], text: 'answer' }, 3500);
  const t = s.blocks.find((b) => b.kind === 'thought');
  assert.ok(t?.kind === 'thought');
  assert.equal(t.startedAt, 1000);
  assert.equal(t.ms, 2500);
});

test('replaying persisted items gives the same thought duration after a reload', () => {
  const items: ThreadItem[] = [
    { kind: 'user', text: 'q', at: 900 },
    { kind: 'event', event: thought('a'), at: 1000 },
    { kind: 'event', event: { type: 'token', ns: [], text: 'x' }, at: 4000 },
    { kind: 'event', event: { type: 'run_end', threadId: 't', reason: 'done' }, at: 4100 }
  ];
  const t = fromItems(items).blocks.find((b) => b.kind === 'thought');
  assert.ok(t?.kind === 'thought');
  assert.equal(t.ms, 3000);
});

test('a snapshot taken mid-run plus the later events equals folding everything', () => {
  const evs: AgentEvent[] = [
    { type: 'run_start', threadId: 't' },
    thought('plan'),
    { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } },
    { type: 'tool_end', ns: [], id: 'a', name: 'ls', output: 'x' },
    { type: 'token', ns: [], text: 'done' }
  ];
  const wire = <T>(x: T): T => JSON.parse(JSON.stringify(x)); // what survives IPC
  const whole = wire(fold(evs, applyUser(emptyState(), 'q', undefined, 0)));
  for (let cut = 0; cut <= evs.length; cut++) {
    const snapshot = wire(fold(evs.slice(0, cut), applyUser(emptyState(), 'q', undefined, 0)));
    assert.deepEqual(wire(fold(evs.slice(cut), snapshot)), whole, `cut at ${cut}`);
  }
});

test('a run that never ended (app quit mid-run) reads as stopped, not running', () => {
  const s = fromItems([
    { kind: 'user', text: 'q', at: 1 },
    { kind: 'event', event: { type: 'run_start', threadId: 't' }, at: 2 },
    { kind: 'event', event: { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } }, at: 3 }
  ]);
  assert.equal(s.status, 'stopped');
  assert.equal(s.blocks.find((b) => b.kind === 'tool')?.kind === 'tool' && (s.blocks.find((b) => b.kind === 'tool') as any).state, 'error');
});

test('shouldShowInitialThinking shows after finished text or artifact_create, but hides during streaming text or active group', () => {
  const start = applyUser(emptyState(), 'q', undefined, 100);
  assert.equal(shouldShowInitialThinking(start), true);

  const streaming = applyEvent(start, { type: 'token', ns: [], text: 'Working...' }, 200);
  assert.equal(shouldShowInitialThinking(streaming), false);

  const finishedText: TState = {
    ...streaming,
    blocks: streaming.blocks.map((b) => (b.kind === 'text' ? { ...b, streaming: false } : b))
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
    blocks: loneStreamingThought.blocks.map((b) => (b.kind === 'thought' ? { ...b, streaming: false, ms: 500 } : b))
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
  let s = applyEvent(emptyState(), { type: 'run_start', threadId: 't' }, 100);
  s = applyEvent(s, { type: 'compacting' }, 110);
  const initial = s.blocks.filter((b) => b.kind === 'compacted');
  assert.equal(initial.length, 1);
  assert.equal(initial[0].kind === 'compacted' && initial[0].streaming, true);
  assert.equal(initial[0].kind === 'compacted' && initial[0].startedAt, 110);
  assert.equal(initial[0].kind === 'compacted' && initial[0].summary, undefined);
  assert.equal(shouldShowInitialThinking(s), false);

  // Leading whitespace does not populate summary until real text arrives.
  s = applyEvent(s, { type: 'summary_token', text: '\n\n  ' }, 120);
  assert.equal(s.blocks[0].kind === 'compacted' && s.blocks[0].summary, undefined);

  s = applyEvent(s, { type: 'summary_token', text: 'Summary starts' }, 200);
  s = applyEvent(s, { type: 'summary_token', text: ' here' }, 210);
  const compacted = s.blocks.filter((b) => b.kind === 'compacted');
  assert.equal(compacted.length, 1);
  assert.equal(compacted[0].kind === 'compacted' && compacted[0].summary, 'Summary starts here');

  // If compaction ends or errors without ever finalizing, the placeholder divider is removed.
  const stopped = applyEvent(s, { type: 'run_end', threadId: 't', reason: 'stopped' }, 300);
  assert.equal(
    stopped.blocks.some((b) => b.kind === 'compacted'),
    false
  );
  const errored = applyEvent(s, { type: 'error', message: 'boom' }, 300);
  assert.equal(
    errored.blocks.some((b) => b.kind === 'compacted'),
    false
  );
});

test('a thought arriving between summary_token and compacted does not duplicate the compacted block', () => {
  let s = applyUser(emptyState(), 'q', undefined, 100);
  s = applyEvent(s, { type: 'run_start', threadId: 't' }, 110);
  s = applyEvent(s, { type: 'summary_token', text: 'partial ' }, 200);
  s = applyEvent(s, thought('replying...'), 300);
  s = applyEvent(s, { type: 'compacted', summary: 'final summary' }, 400);

  const compacted = s.blocks.filter((b) => b.kind === 'compacted');
  assert.equal(compacted.length, 1);
  assert.equal(compacted[0].kind === 'compacted' && compacted[0].summary, 'final summary');
  assert.equal(compacted[0].kind === 'compacted' && compacted[0].streaming, false);

  // A second compaction later in the conversation still produces its own block.
  s = applyEvent(s, { type: 'compacted', summary: 'second summary' }, 900);
  const compacted2 = s.blocks.filter((b) => b.kind === 'compacted');
  assert.equal(compacted2.length, 2);
  assert.equal(compacted2[1].kind === 'compacted' && compacted2[1].summary, 'second summary');
});

test('thinkingStartedAt anchors to compaction start or run start instead of an old user message', () => {
  const oldUser = applyUser(emptyState(), 'old question', undefined, 1_000);
  let s = applyEvent(oldUser, { type: 'run_end', threadId: 't', reason: 'done' }, 2_000);
  assert.equal(thinkingStartedAt(s), 1_000);

  // Manual compaction starts 7001s later with no new user message.
  const compactAt = 7_002_000;
  s = applyEvent(s, { type: 'compacting' }, compactAt);
  assert.equal(thinkingStartedAt(s), compactAt);

  s = applyEvent(s, { type: 'run_start', threadId: 't' }, compactAt + 50);
  assert.equal(thinkingStartedAt(s), compactAt);

  // After compaction finishes, the run is still anchored to runStartedAt, not the old user message.
  s = applyEvent(s, { type: 'compacted', summary: 'done' }, compactAt + 3_000);
  assert.equal(thinkingStartedAt(s), compactAt + 50);

  // Once the run ends, transient run timestamps are cleared.
  s = applyEvent(s, { type: 'run_end', threadId: 't', reason: 'done' }, compactAt + 4_000);
  assert.equal(s.compactingAt, undefined);
  assert.equal(s.runStartedAt, undefined);
  assert.equal(thinkingStartedAt(s), 1_000);
});

test('a quiet user message (the user speaking to huddle experts) is in the chat but does not make it run', () => {
  const quiet = applyUser(emptyState(), '@Critic is it fair?', undefined, 0, true);
  assert.equal(quiet.status, 'idle');
  assert.deepEqual(
    quiet.blocks.map((b) => b.kind),
    ['user']
  );
  assert.equal(applyUser(emptyState(), 'hello', undefined, 0).status, 'running');
  // And after a reload from saved items it still reads idle.
  assert.equal(fromItems([{ kind: 'user', text: '@Critic hi', quiet: true, at: 0 }]).status, 'idle');
});
