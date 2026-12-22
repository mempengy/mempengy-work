import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, RUN_LIMITS, limitsOf } from '../../src/shared/limits';
import { TOOLS } from '../../src/shared/policy';

test('every tool the policy knows has a row in the limits table, and no row names a tool that does not exist', () => {
  const missing = Object.keys(TOOLS).filter((t) => !LIMITS[t]);
  assert.deepEqual(missing, [], 'Add these to LIMITS in src/shared/limits.ts, saying how the loop guard and result clearing treat them.');
  assert.deepEqual(
    Object.keys(LIMITS).filter((t) => !TOOLS[t]),
    []
  );
});

test('a tool that changes things is never cleared from the history, and a poll is never taken for a loop', () => {
  for (const [name, l] of Object.entries(LIMITS)) {
    if (l.changes) {
      assert.ok(!l.rereadable, `${name}: its result describes a change, not something to fetch again`);
    }

    if (l.changes) {
      assert.equal(l.repeat, 'guard', `${name}: a failing edit repeated is a stuck run`);
    }
  }

  for (const t of ['bash_output', 'bash_status', 'browser_snapshot', 'browser_click', 'write_todos', 'task', 'ask_user']) {
    assert.equal(LIMITS[t].repeat, 'free', t);
  }
});

test('the tools that edit a document or the project reset the loop guard', () => {
  for (const t of [
    'edit_file',
    'multi_edit',
    'write_file',
    'artifact_edit',
    'office_replace',
    'pptx_edit',
    'xlsx_write',
    'write_docx',
    'flow_update',
    'html_update',
    'git_commit'
  ]) {
    assert.ok(LIMITS[t].changes, t);
  }

  for (const t of ['read_file', 'artifact_read', 'office_read', 'bash', 'web_fetch']) {
    assert.ok(!LIMITS[t].changes, t);
  }
});

test('a tool the table does not know is guarded and never cleared', () => {
  assert.deepEqual(limitsOf('some_connector_tool'), { repeat: 'guard' });
});

test('thresholds make sense, and Work chats start with a note only and no ceiling', () => {
  for (const m of ['code', 'work'] as const) {
    const r = RUN_LIMITS[m];
    assert.ok(r.warnAt >= 2);
    if (r.refuseAt !== null) {
      assert.ok(r.refuseAt > r.warnAt);
    }

    if (r.tokens !== null) {
      assert.ok(r.tokens > 0);
    }
  }

  assert.equal(RUN_LIMITS.work.refuseAt, null);
  assert.equal(RUN_LIMITS.work.tokens, null);
  assert.equal(RUN_LIMITS.code.tokens, 4_000_000);
});

test('result clearing reaches the document tools of work chats, and only those that can be called again', () => {
  for (const t of ['artifact_read', 'office_read', 'office_outline', 'web_fetch', 'read_document']) {
    assert.ok(LIMITS[t].rereadable, t);
  }

  for (const t of ['artifact_edit', 'office_replace', 'ask_user', 'task', 'memory_save']) {
    assert.ok(!LIMITS[t].rereadable, t);
  }
});
