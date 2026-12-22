import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeListChatModel } from '@langchain/core/utils/testing';
import { runHuddle } from '../../../evals/huddle/run';
import { HUDDLE_TASKS } from '../../../evals/huddle/tasks';

/** A scripted model: it answers in turn and takes no tools, so the harness can be run without any provider or cost. */
function scripted(lines: string[]) {
  const m = new FakeListChatModel({ responses: lines });
  (m as unknown as { bindTools: () => unknown }).bindTools = () => m;

  return m;
}

test('the harness runs a solo chat on a scripted model and records the answer and the document', async () => {
  const model = scripted(['A short answer.']);
  const task = HUDDLE_TASKS[0];
  const r = await runHuddle(task, 'solo', { model: 'fake:scripted', resolveModel: () => model, timeoutMs: 60_000, idleMs: 1_000 });
  assert.notEqual(r.ended, 'error', r.error);
  assert.match(r.document, /Acme Notes 2027/);
  assert.equal(r.floor.length, 0);
});

test('a huddle run starts, sends the request and stops without hanging when nothing ends it', async () => {
  const model = scripted(['First take.', 'Second take.', 'Third take.', 'Fourth take.', 'Fifth take.', 'Sixth take.', 'Seventh take.', 'Eighth take.']);
  const task = HUDDLE_TASKS[0];
  const r = await runHuddle(task, 'threads', { model: 'fake:scripted', resolveModel: () => model, timeoutMs: 60_000, idleMs: 2_000 });
  assert.notEqual(r.ended, 'error', r.error);
  assert.equal(r.ended, 'stalled', 'nothing ends the huddle, so it is reported as stalled');
  assert.ok(r.members.length === task.hats.length, 'every expert joined');
});
