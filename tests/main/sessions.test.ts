import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { SessionStore, type Sink } from '../../src/main/sessions';
import { foldItem, type ChatDelta } from '../../src/shared/session';
import { emptyState, type TState } from '../../src/shared/transcript';
import type { AgentEvent } from '../../src/shared/events';

const wire = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value)); // what survives IPC

function setup() {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const thread = threads.create(null, 'm');
  const window = () => {
    const got: ChatDelta[] = [];
    const sink: Sink = { send: (delta) => got.push(wire(delta)), alive: () => true };

    return { got, sink };
  };

  return { threads, transcripts, sessions, id: thread.id, window };
}

const run = (id: string): AgentEvent[] => [
  { type: 'run_start', threadId: id },
  { type: 'thought', ns: [], text: 'thinking' },
  { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } },
  { type: 'usage', input: 10, limit: 100 },
  { type: 'tool_end', ns: [], id: 'a', name: 'ls', output: 'x' },
  { type: 'token', ns: [], text: 'done' }
];

test('a window attached before the run sees every change, in order, numbered from 1', () => {
  const { sessions, id, window } = setup();
  const view = window();
  sessions.attach(view.sink);
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  for (const e of run(id)) {
    sessions.emit(id, e);
  }

  assert.deepEqual(
    view.got.map((delta) => delta.seq),
    [1, 2, 3, 4, 5, 6, 7]
  );
  assert.equal(view.got[0].item.kind, 'user');
});

test('reload mid-run: a fresh window gets the snapshot, then the rest, and ends up where the run is', () => {
  const { sessions, id, window } = setup();
  const before = window();
  sessions.attach(before.sink);
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  const evs = run(id);
  for (const e of evs.slice(0, 3)) {
    sessions.emit(id, e);
  }

  // Cmd+R: the old page is gone, a new one attaches and asks for the chat.
  sessions.detach(before.sink);
  const after = window();
  const live = sessions.attach(after.sink);
  assert.deepEqual(live, [{ threadId: id, status: 'running' }], 'the run in progress is reported on attach');
  const snap = wire(sessions.snapshot(id));
  assert.equal(snap.state.status, 'running');

  for (const e of evs.slice(3)) {
    sessions.emit(id, e);
  }

  let copy: TState = snap.state;
  for (const delta of after.got) {
    if (delta.seq > snap.seq) {
      copy = foldItem(copy, delta.item, delta.at);
    }
  }

  assert.deepEqual(wire(copy), wire(sessions.snapshot(id).state));
  assert.equal(copy.status, 'running');
  assert.ok(copy.blocks.some((block) => block.kind === 'thought'));
});

test('usage is kept in the live state although it is not saved', () => {
  const { sessions, transcripts, id } = setup();
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  for (const e of run(id)) {
    sessions.emit(id, e);
  }

  assert.deepEqual(sessions.snapshot(id).state.usage, { input: 10, limit: 100 });
  const saved = transcripts
    .load(id)
    .filter((i) => i.kind === 'event')
    .map((i) => (i as { event: { type: string } }).event.type);
  assert.ok(!saved.includes('usage'));
  assert.ok(saved.includes('tool_end'));
});

test('a title or artifact draft is shown but never counted or folded', () => {
  const { sessions, id, window } = setup();
  const view = window();
  sessions.attach(view.sink);
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'title', title: 'A title' });
  sessions.emit(id, { type: 'token', ns: [], text: 'hi' });
  const [user, title, token] = view.got;
  assert.equal(title.transient, true);
  assert.equal(title.seq, user.seq, 'a transient delta repeats the latest seq');
  assert.equal(token.seq, user.seq + 1, 'and does not use one up');
});

test('a session made by the first event does not apply that event twice', () => {
  const { sessions, id } = setup();
  sessions.emit(id, { type: 'run_start', threadId: id });
  sessions.emit(id, { type: 'token', ns: [], text: 'a' });
  const texts = sessions.snapshot(id).state.blocks.filter((block) => block.kind === 'text');
  assert.equal(texts.length, 1);
  assert.equal((texts[0] as { text: string }).text, 'a');
});

test('after a restart the chat is rebuilt from its log, and a run that never ended reads as stopped', () => {
  const { threads, sessions, id, transcripts } = setup();
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'run_start', threadId: id });
  const restarted = new SessionStore(threads, transcripts);
  assert.equal(restarted.snapshot(id).state.status, 'stopped');
  assert.deepEqual(restarted.attach({ send() {}, alive: () => true }), []);
});

test('a rewind replaces what windows have', () => {
  const { sessions, id, window, transcripts } = setup();
  const view = window();
  sessions.attach(view.sink);
  sessions.user(id, 'one', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'done' });
  sessions.user(id, 'two', { attachments: [], checkpointId: null });
  const second = transcripts.userRow(id, 1)!;
  transcripts.truncateFromItem(id, second.id);
  sessions.rewound(id);
  const last = view.got[view.got.length - 1];
  assert.equal(last.item.kind, 'reset');
  assert.equal(foldItem(emptyState(), last.item, 0).blocks.filter((block) => block.kind === 'user').length, 1);
});

test('a window that has gone away is dropped, not sent to', () => {
  const { sessions, id } = setup();
  let alive = true;
  let sent = 0;
  sessions.attach({ send: () => sent++, alive: () => alive });
  sessions.emit(id, { type: 'run_start', threadId: id });
  alive = false;
  sessions.emit(id, { type: 'token', ns: [], text: 'x' });
  assert.equal(sent, 1);
});

test('queued messages are part of the chat state, shown to windows and kept across a restart', () => {
  const { sessions, threads, id, window, transcripts } = setup();
  const view = window();
  sessions.attach(view.sink);
  assert.equal(sessions.enqueue(id, '  next  ', []), true);
  const last = view.got[view.got.length - 1];
  assert.equal(last.item.kind, 'queue');
  assert.deepEqual(
    sessions.snapshot(id).state.queue?.items.map((i) => i.text),
    ['next']
  );
  const restarted = new SessionStore(threads, transcripts);
  assert.deepEqual(
    restarted.snapshot(id).state.queue?.items.map((i) => i.text),
    ['next']
  );
});

test('a clean finish sends the queued messages one at a time, in order', () => {
  const { sessions, id } = setup();
  sessions.enqueue(id, 'a', []);
  sessions.enqueue(id, 'b', []);
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'run_start', threadId: id });
  assert.equal(sessions.takeNext(id), null, 'not while the agent is working');
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'done' });
  assert.equal(sessions.takeNext(id)?.text, 'a');
  assert.deepEqual(
    sessions.snapshot(id).state.queue?.items.map((i) => i.text),
    ['b']
  );
});

test('a stop pauses the queue; resuming sends the next message even though the chat reads as stopped', () => {
  const { sessions, id } = setup();
  sessions.enqueue(id, 'a', []);
  sessions.emit(id, { type: 'run_start', threadId: id });
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'stopped' });
  assert.equal(sessions.takeNext(id), null);
  assert.equal(sessions.snapshot(id).state.queue?.paused, true);
  sessions.resumeQueue(id);
  assert.equal(sessions.takeNext(id, true)?.text, 'a');
});

test('a full queue refuses more, and clearing empties it', () => {
  const { sessions, id } = setup();
  for (let i = 0; i < 10; i++) {
    assert.equal(sessions.enqueue(id, String(i), []), true);
  }

  assert.equal(sessions.enqueue(id, 'one too many', []), false);
  sessions.clearQueue(id);
  assert.equal(sessions.snapshot(id).state.queue?.items.length, 0);
});

test('context usage survives a restart; a rewind forgets it and the queue', () => {
  const { sessions, threads, id, transcripts } = setup();
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'usage', input: 42, limit: 100 });
  sessions.enqueue(id, 'later', []);
  const restarted = new SessionStore(threads, transcripts);
  assert.deepEqual(restarted.snapshot(id).state.usage, { input: 42, limit: 100 });
  restarted.rewound(id);
  assert.equal(restarted.snapshot(id).state.usage, undefined);
  assert.equal(restarted.snapshot(id).state.queue, undefined);
  assert.equal(new SessionStore(threads, transcripts).snapshot(id).state.queue, undefined, 'and it stays forgotten');
});

test('startup recovery ends a run the last quit cut short, halts its tools and holds its queue', () => {
  const { sessions, threads, id, transcripts } = setup();
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'run_start', threadId: id });
  sessions.emit(id, { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } });
  sessions.enqueue(id, 'later', []);

  const restarted = new SessionStore(threads, transcripts);
  assert.deepEqual(restarted.recover(), [id]);
  const state = restarted.snapshot(id).state;
  assert.equal(state.status, 'stopped');
  assert.equal(
    state.blocks.find((block) => block.kind === 'tool')?.kind === 'tool' && (state.blocks.find((block) => block.kind === 'tool') as { state: string }).state,
    'stopped'
  );
  assert.equal(state.queue?.paused, true);
  assert.deepEqual(new SessionStore(threads, transcripts).recover(), [], 'a second start finds nothing more to fix');
});

test('startup recovery leaves runs that finished or stopped to ask the user alone', () => {
  const { sessions, threads, id, transcripts } = setup();
  const asking = threads.create(null, 'm').id;
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'run_start', threadId: id });
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'done' });
  sessions.user(asking, 'q', { attachments: [], checkpointId: null });
  sessions.emit(asking, { type: 'run_start', threadId: asking });
  sessions.emit(asking, { type: 'interrupt', requests: [{ call: { id: 'x', name: 'execute', args: {} }, allowed: ['approve'] }] });
  sessions.emit(asking, { type: 'run_end', threadId: asking, reason: 'interrupted' });
  const restarted = new SessionStore(threads, transcripts);
  assert.deepEqual(restarted.recover(), []);
  assert.equal(restarted.snapshot(asking).state.status, 'approval');
  assert.equal(restarted.snapshot(id).state.status, 'idle');
});

test('a resumed run is not mistaken for an orphan, and one cut short after resuming is', () => {
  const { sessions, threads, id, transcripts } = setup();
  sessions.emit(id, { type: 'run_start', threadId: id });
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'interrupted' });
  sessions.emit(id, { type: 'decision', decisions: [{ type: 'approve' }] });
  sessions.emit(id, { type: 'run_start', threadId: id });
  assert.deepEqual(new SessionStore(threads, transcripts).recover(), [id]);
});

test('idle chats beyond the limit leave memory, and come back from the log unchanged', () => {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts, 2);
  const ids = [0, 1, 2, 3].map(() => threads.create(null, 'm').id);
  for (const id of ids) {
    sessions.user(id, `msg ${id}`, { attachments: [], checkpointId: null });
    sessions.emit(id, { type: 'token', ns: [], text: 'hello' });
    sessions.emit(id, { type: 'run_end', threadId: id, reason: 'done' });
  }

  assert.ok(sessions.loaded <= 2);
  const back = sessions.snapshot(ids[0]).state;
  assert.deepEqual(
    back.blocks.map((block) => block.kind),
    ['user', 'text']
  );
  assert.equal(back.status, 'idle');
});

test('a chat that is working or waiting is never evicted', () => {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts, 1);
  const busy = threads.create(null, 'm').id;
  sessions.user(busy, 'q', { attachments: [], checkpointId: null });
  sessions.emit(busy, { type: 'run_start', threadId: busy });
  for (let i = 0; i < 4; i++) {
    sessions.snapshot(threads.create(null, 'm').id);
  }

  assert.equal(sessions.snapshot(busy).state.status, 'running');
  assert.deepEqual(sessions.attach({ send() {}, alive: () => true }), [{ threadId: busy, status: 'running' }]);
});

test('numbers stay above what a window has seen after a chat is rebuilt, so the window refetches rather than skipping', () => {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts, 1);
  const first = threads.create(null, 'm').id;
  const second = threads.create(null, 'm').id;
  sessions.user(first, 'q', { attachments: [], checkpointId: null });
  sessions.emit(first, { type: 'run_end', threadId: first, reason: 'done' });
  const seen = sessions.snapshot(first).seq;
  sessions.snapshot(second); // a leaves memory
  sessions.user(second, 'x', { attachments: [], checkpointId: null });
  const rebuilt = sessions.snapshot(first).seq;
  assert.ok(rebuilt >= seen, `${rebuilt} >= ${seen}`);
  const got: ChatDelta[] = [];
  sessions.attach({ send: (delta) => got.push(delta), alive: () => true });
  sessions.enqueue(first, 'next', []);
  assert.ok(got[got.length - 1].seq > seen);
});

test('recovery checks the last run boundary per chat even when messages and other events follow', () => {
  const { threads, transcripts, sessions, id } = setup();
  const done = threads.create(null, 'm').id;
  const neverStarted = threads.create(null, 'm').id;
  assert.equal(sessions.hasRunningChat(), false);
  for (const threadId of [id, done]) {
    sessions.emit(threadId, { type: 'run_start', threadId });
    sessions.emit(threadId, { type: 'run_end', threadId, reason: 'done' });
  }

  sessions.emit(id, { type: 'run_start', threadId: id });
  assert.equal(sessions.hasRunningChat(), true);
  for (const threadId of [id, done, neverStarted]) {
    transcripts.appendUser(threadId, 'follow-up');
    transcripts.appendEvent(threadId, { type: 'decision', decisions: [{ type: 'approve' }] });
  }

  assert.deepEqual(transcripts.orphanedRuns(), [id]);
  assert.deepEqual(new SessionStore(threads, transcripts).recover(), [id]);
  assert.deepEqual(transcripts.orphanedRuns(), []);
});
