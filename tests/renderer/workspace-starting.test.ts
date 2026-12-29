// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
