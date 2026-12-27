// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { announceSend, onSend } from '../../src/renderer/src/chat-sends';

test('every listener hears which chat was sent to, until it stops listening', () => {
  const first: string[] = [];
  const second: string[] = [];
  const stopFirst = onSend((threadId) => first.push(threadId));
  const stopSecond = onSend((threadId) => second.push(threadId));

  announceSend('one');
  stopFirst();
  announceSend('two');
  stopSecond();
  announceSend('three');

  assert.deepEqual(first, ['one']);
  assert.deepEqual(second, ['one', 'two']);
});
