import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, RUN_LIMITS, limitsOf } from '../../src/shared/limits';
import { TOOLS } from '../../src/shared/policy';

test('every tool the policy knows has a row in the limits table, and no row names a tool that does not exist', () => {
  const missing = Object.keys(TOOLS).filter((toolName) => !LIMITS[toolName]);
  assert.deepEqual(missing, [], 'Add these to LIMITS in src/shared/limits.ts, saying how the loop guard and result clearing treat them.');
  assert.deepEqual(
    Object.keys(LIMITS).filter((toolName) => !TOOLS[toolName]),
    []
  );
});

test('a tool that changes things is never cleared from the history, and a poll is never taken for a loop', () => {
  for (const [name, limit] of Object.entries(LIMITS)) {
    if (limit.changes) {
      assert.ok(!limit.rereadable, `${name}: its result describes a change, not something to fetch again`);
    }

    if (limit.changes) {
      assert.equal(limit.repeat, 'guard', `${name}: a failing edit repeated is a stuck run`);
    }
  }

  for (const toolName of ['bash_output', 'bash_status', 'browser_snapshot', 'browser_click', 'write_todos', 'task', 'ask_user']) {
    assert.equal(LIMITS[toolName].repeat, 'free', toolName);
  }
});

test('the tools that edit a document or the project reset the loop guard', () => {
  for (const toolName of [
    'edit_file',
    'multi_edit',
    'write_file',
    'artifact_edit',
    'office_replace',
    'office_pptx_edit',
    'office_xlsx_write',
    'write_docx',
    'flow_update',
    'html_update',
    'git_commit'
  ]) {
    assert.ok(LIMITS[toolName].changes, toolName);
  }

  for (const toolName of ['read_file', 'artifact_read', 'office_read', 'bash', 'web_fetch']) {
    assert.ok(!LIMITS[toolName].changes, toolName);
  }
});

test('a tool the table does not know is guarded and never cleared', () => {
  assert.deepEqual(limitsOf('some_connector_tool'), { repeat: 'guard' });
});

test('thresholds make sense, and Work chats start with a note only and no ceiling', () => {
  for (const mode of ['code', 'work'] as const) {
    const limits = RUN_LIMITS[mode];
    assert.ok(limits.warnAt >= 2);
    if (limits.refuseAt !== null) {
      assert.ok(limits.refuseAt > limits.warnAt);
    }

    if (limits.tokens !== null) {
      assert.ok(limits.tokens > 0);
    }
  }

  assert.equal(RUN_LIMITS.work.refuseAt, null);
  assert.equal(RUN_LIMITS.work.tokens, null);
  assert.equal(RUN_LIMITS.code.tokens, 4_000_000);
});

test('result clearing reaches the document tools of work chats, and only those that can be called again', () => {
  for (const toolName of ['artifact_read', 'office_read', 'office_outline', 'web_fetch', 'read_document']) {
    assert.ok(LIMITS[toolName].rereadable, toolName);
  }

  for (const toolName of ['artifact_edit', 'office_replace', 'ask_user', 'task', 'memory_save']) {
    assert.ok(!LIMITS[toolName].rereadable, toolName);
  }
});
