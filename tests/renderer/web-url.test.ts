import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatWebPath, parseWebPath } from '../../src/renderer/src/transport/web-url';

test('parseWebPath parses project+thread, standalone thread, and root paths', () => {
  assert.deepEqual(parseWebPath('/p/proj-1/t/thread-9'), { projectId: 'proj-1', threadId: 'thread-9' });
  assert.deepEqual(parseWebPath('/p/proj%201/t/thread%209/'), { projectId: 'proj 1', threadId: 'thread 9' });
  assert.deepEqual(parseWebPath('/t/thread-42'), { projectId: null, threadId: 'thread-42' });
  assert.deepEqual(parseWebPath('/'), { projectId: null, threadId: null });
  assert.deepEqual(parseWebPath('/unknown/path'), { projectId: null, threadId: null });
});

test('formatWebPath formats canonical project+thread, standalone thread, and root paths', () => {
  assert.equal(formatWebPath('proj-1', 'thread-9'), '/p/proj-1/t/thread-9');
  assert.equal(formatWebPath(null, 'thread-42'), '/t/thread-42');
  assert.equal(formatWebPath('proj-1', null), '/');
  assert.equal(formatWebPath(undefined, undefined), '/');
});
