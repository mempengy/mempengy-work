import { test } from 'node:test';
import assert from 'node:assert/strict';
import { worthShowing } from '../../src/main/turn-changes';

const f = (...status: ('A' | 'M' | 'D')[]) => status.map((s) => ({ status: s }));

test('code chats always show changes', () => assert.equal(worthShowing('code', false, f('A')), true));
test('nothing changed shows nothing', () => assert.equal(worthShowing('code', true, []), false));
test('work: only new scratch files stay quiet', () => assert.equal(worthShowing('work', false, f('A', 'A')), false));
test('work: modifying or deleting an existing file shows', () => {
  assert.equal(worthShowing('work', false, f('A', 'M')), true);
  assert.equal(worthShowing('work', false, f('D')), true);
});
test('work: any change in a linked folder shows', () => assert.equal(worthShowing('work', true, f('A')), true));
