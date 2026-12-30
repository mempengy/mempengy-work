// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addPendingBubble,
  clearPendingBubbles,
  consumePendingBubbles,
  followSubmission,
  isBeingSent,
  losePreparations,
  pendingBubblesOf,
  pendingQueueIdsOf
} from '@mempengy/ui/session-progress';
import { workspaceStarting, setWorkspaceStarting, showPreparation } from '@mempengy/ui/tool-drafts';

test('preparation keeps one clock across the steps and a retry gets a new clock', () => {
  showPreparation('chat', 'session', 100);
  showPreparation('chat', 'project', 200, 'my-app');
  assert.deepEqual(workspaceStarting.value.chat, { at: 100, phase: 'project', name: 'my-app' });
  showPreparation('chat', 'restoring', 300);
  assert.equal(workspaceStarting.value.chat.at, 100);
  showPreparation('chat', 'failed', 400);
  showPreparation('chat', 'session', 500);
  assert.equal(workspaceStarting.value.chat.at, 500);
  setWorkspaceStarting('chat', null);
});

test('a chat is shown as starting a computer until it has started or failed, and others are left alone', () => {
  setWorkspaceStarting('a', 100);
  setWorkspaceStarting('b', 200);
  assert.deepEqual(workspaceStarting.value, { a: { at: 100 }, b: { at: 200 } });

  setWorkspaceStarting('a', null);
  assert.deepEqual(workspaceStarting.value, { b: { at: 200 } });

  const before = workspaceStarting.value;
  setWorkspaceStarting('a', null);
  assert.equal(workspaceStarting.value, before, 'ending what is not shown changes nothing');
  setWorkspaceStarting('b', null);
  assert.deepEqual(workspaceStarting.value, {});
});

/** A message on its way, which the test answers for the server. */
function submitted(threadId: string) {
  let resolve!: (outcome: 'sent' | 'notSent') => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<'sent' | 'notSent'>((...settlers) => {
    [resolve, reject] = settlers;
  });

  return { outcome: followSubmission(threadId, () => promise), resolve, reject };
}

const phaseOf = (threadId: string) => workspaceStarting.value[threadId]?.phase;

test('a session that was starting when the server ended is said to have failed', async () => {
  const { outcome, reject } = submitted('chat');
  showPreparation('chat', 'session', 100);
  reject(new TypeError('Failed to fetch'));
  await assert.rejects(outcome, /Failed to fetch/);
  assert.equal(phaseOf('chat'), 'failed');

  // Trying again takes the failure away, also when no word of the session comes.
  assert.equal(isBeingSent('chat'), false);
  const again = submitted('chat');
  assert.equal(isBeingSent('chat'), true);
  again.resolve('sent');
  assert.equal(await again.outcome, 'sent');
  assert.equal(phaseOf('chat'), undefined);
});

test('a request that fails with no session starting says nothing of one', async () => {
  const { outcome, reject } = submitted('chat');
  reject(new Error('no'));
  await assert.rejects(outcome);
  assert.equal(phaseOf('chat'), undefined);
});

test('when the connection is lost, a message still under way is told by its answer, and another window’s has failed', async () => {
  const own = submitted('own');
  const stopped = submitted('stopped');
  for (const chat of ['own', 'stopped', 'theirs', 'elsewhere']) {
    showPreparation(chat, 'session', 100);
  }

  setWorkspaceStarting('computer', 100);
  losePreparations((threadId) => threadId !== 'elsewhere');
  assert.deepEqual(['own', 'stopped', 'theirs', 'elsewhere', 'computer'].map(phaseOf), ['session', 'session', 'failed', 'session', undefined]);
  assert.ok(workspaceStarting.value.computer, 'a computer that starts for a running call is another matter');

  own.resolve('sent');
  stopped.resolve('notSent');
  await Promise.all([own.outcome, stopped.outcome]);
  assert.deepEqual([phaseOf('own'), phaseOf('stopped')], [undefined, undefined]);
  workspaceStarting.value = {};
});

test('a message refused because another window’s is on its way leaves that one’s line', async () => {
  const { outcome, resolve } = submitted('chat');
  showPreparation('chat', 'session', 100);
  resolve('notSent');
  await outcome;
  assert.equal(phaseOf('chat'), 'session');
  workspaceStarting.value = {};
});

test('pending bubbles stay visible across session startup until consumed by real user deltas', async () => {
  let resolve!: (outcome: 'sent' | 'notSent' | 'queued') => void;
  const promise = new Promise<'sent' | 'notSent' | 'queued'>((done) => {
    resolve = done;
  });

  const outcome = followSubmission('chat', () => promise, { text: 'first', attachments: [], at: 100 });
  showPreparation('chat', 'session', 100);
  assert.deepEqual(
    pendingBubblesOf('chat').map((bubble) => bubble.text),
    ['first']
  );

  // Promoting a queued item with "Send now" while starting adds it as a bubble and tracks its queue ID.
  addPendingBubble('chat', { text: 'promoted', attachments: [], at: 150, fromQueueId: 'q-2' });
  addPendingBubble('chat', { text: 'promoted', attachments: [], at: 160, fromQueueId: 'q-2' });
  assert.deepEqual(
    pendingBubblesOf('chat').map((bubble) => bubble.text),
    ['first', 'promoted']
  );
  assert.deepEqual([...pendingQueueIdsOf('chat')], ['q-2']);

  // When the first submission resolves 'sent', the pending bubble stays until the real user delta arrives.
  resolve('sent');
  assert.equal(await outcome, 'sent');
  assert.equal(phaseOf('chat'), undefined);
  assert.deepEqual(
    pendingBubblesOf('chat').map((bubble) => bubble.text),
    ['first', 'promoted']
  );

  consumePendingBubbles('chat', 1);
  assert.deepEqual(
    pendingBubblesOf('chat').map((bubble) => bubble.text),
    ['promoted']
  );

  consumePendingBubbles('chat', 1);
  assert.deepEqual(pendingBubblesOf('chat'), []);
  clearPendingBubbles('chat');
  workspaceStarting.value = {};
});

test('a submission that is queued removes its own pending bubble and preserves the starting line', async () => {
  showPreparation('chat', 'session', 100);
  const outcome = await followSubmission('chat', async () => 'queued', { text: 'second', attachments: [], at: 200 });
  assert.equal(outcome, 'queued');
  assert.equal(phaseOf('chat'), 'session');
  assert.deepEqual(pendingBubblesOf('chat'), []);
  workspaceStarting.value = {};
});
