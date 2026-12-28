// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspaceStarting, setWorkspaceStarting } from '@mempengy/ui/tool-drafts';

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
