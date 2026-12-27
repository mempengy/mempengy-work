import { test } from 'node:test';
import assert from 'node:assert/strict';
import { worthShowing } from '@mempengy/core/turn-changes';

const statusOf = (...status: ('A' | 'M' | 'D')[]) => status.map((letter) => ({ status: letter }));

test('code chats always show changes', () => assert.equal(worthShowing('code', false, statusOf('A')), true));
test('nothing changed shows nothing', () => assert.equal(worthShowing('code', true, []), false));
test('work: only new scratch files stay quiet', () => assert.equal(worthShowing('work', false, statusOf('A', 'A')), false));
test('work: modifying or deleting an existing file shows', () => {
  assert.equal(worthShowing('work', false, statusOf('A', 'M')), true);
  assert.equal(worthShowing('work', false, statusOf('D')), true);
});
test('work: any change in a linked folder shows', () => assert.equal(worthShowing('work', true, statusOf('A')), true));
