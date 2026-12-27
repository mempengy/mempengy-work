import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SWITCH_MS, WorkingTabs } from '@mempengy/features/browser/server/working';
import { CaptureChoice } from '@mempengy/core/capture-choice';

const choice = () => new CaptureChoice<string>({ windowId: () => 7, tabFrame: (tabId) => (tabId === 'b_1' ? 'page' : undefined) });

test('streams only what the agent works in', () => {
  const capture = choice();
  capture.choose({ kind: 'window', windowId: 7 });
  assert.deepEqual(capture.take(), { id: 'window:7:0', name: 'window' });
  capture.choose({ kind: 'window', windowId: 8 });
  assert.equal(capture.take(), null);
  capture.choose({ kind: 'tab', tabId: 'b_1' });
  assert.equal(capture.take(), 'page');
  capture.choose({ kind: 'tab', tabId: 'b_2' });
  assert.equal(capture.take(), null);
});

test('gives nothing that was not asked for, and each choice once', () => {
  const capture = choice();
  assert.equal(capture.take(), null);
  capture.choose({ kind: 'tab', tabId: 'b_1' });
  capture.take();
  assert.equal(capture.take(), null);
});

test('follows a chat from tab to tab, but not faster than the card can be read', () => {
  let time = 0;
  const changes: string[] = [];
  const working = new WorkingTabs(
    (tabId, isWorking) => changes.push(`${tabId} ${isWorking ? 'on' : 'off'}`),
    () => time
  );
  working.use('chat', 'b_1');
  working.use('chat', 'b_2');
  assert.deepEqual(working.list(), ['b_1']);

  time = SWITCH_MS;
  working.use('chat', 'b_2');
  assert.deepEqual(changes, ['b_1 on', 'b_1 off', 'b_2 on']);

  working.drop('b_2');
  assert.equal(working.has('b_2'), false);
  working.use('chat', 'b_1');
  working.end('chat');
  assert.deepEqual(working.list(), []);
});
