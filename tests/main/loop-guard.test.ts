import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolMessage } from '@langchain/core/messages';
import { loopGuard } from '@mempengy/core/agent/loop-guard';
import { RUN_LIMITS } from '@mempengy/shared/limits';

const WARN_AT = RUN_LIMITS.code.warnAt;
const REFUSE_AT = RUN_LIMITS.code.refuseAt as number;

type Handler = (request: unknown) => Promise<unknown>;
const guard = loopGuard() as unknown as { wrapToolCall: (request: unknown, handler: Handler) => Promise<ToolMessage> };

/** Drives the guard the way the agent does: each call gets the next result from `results`. */
function drive(thread = 't') {
  let ran = 0;

  return {
    get ran() {
      return ran;
    },
    call: (name: string, args: object, result: string, status: 'success' | 'error' = 'success') =>
      guard.wrapToolCall({ toolCall: { name, args, id: `id${ran}` }, runtime: { configurable: { thread_id: thread } } }, async () => {
        ran++;

        return new ToolMessage({ content: result, tool_call_id: `id${ran}`, name, status });
      })
  };
}

const text = (message: ToolMessage) => String(message.content);

test('the same call with the same result: a note on the third, a refusal after the fifth', async () => {
  const driver = drive('a');
  for (let i = 1; i < WARN_AT; i++) {
    assert.equal(text(await driver.call('bash', { command: 'npm test' }, 'FAIL x')), 'FAIL x');
  }

  assert.match(text(await driver.call('bash', { command: 'npm test' }, 'FAIL x')), /exact call 3 times/);
  for (let i = WARN_AT + 1; i <= REFUSE_AT; i++) {
    assert.equal(text(await driver.call('bash', { command: 'npm test' }, 'FAIL x')), 'FAIL x');
  }

  const refused = await driver.call('bash', { command: 'npm test' }, 'FAIL x');
  assert.match(text(refused), /^Refused: bash was called 5 times/);
  assert.equal(refused.status, 'error');
  assert.equal(driver.ran, REFUSE_AT, 'the refused call did not run');
});

test('a different result starts the count again', async () => {
  const driver = drive('b');
  await driver.call('bash', { command: 'npm test' }, 'FAIL 3');
  await driver.call('bash', { command: 'npm test' }, 'FAIL 3');
  await driver.call('bash', { command: 'npm test' }, 'FAIL 2');
  assert.equal(text(await driver.call('bash', { command: 'npm test' }, 'FAIL 2')), 'FAIL 2');
});

test('a successful edit clears the count, so a retry after a fix is not held against the model', async () => {
  const driver = drive('c');
  for (let i = 0; i < REFUSE_AT; i++) {
    await driver.call('bash', { command: 'npm test' }, 'FAIL');
  }

  await driver.call('edit_file', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }, 'Successfully replaced 1 instance');
  assert.equal(text(await driver.call('bash', { command: 'npm test' }, 'FAIL')), 'FAIL');
});

test('a failed edit does not clear it', async () => {
  const driver = drive('d');
  for (let i = 0; i < REFUSE_AT; i++) {
    await driver.call('bash', { command: 'npm test' }, 'FAIL');
  }

  await driver.call('edit_file', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }, 'Error: String not found', 'error');
  assert.match(text(await driver.call('bash', { command: 'npm test' }, 'FAIL')), /^Refused/);
});

test('argument order does not matter, other arguments are other calls, other chats are separate', async () => {
  const driver = drive('e');
  for (let i = 0; i < REFUSE_AT; i++) {
    await driver.call('search', { pattern: 'x', glob: '*.ts' }, 'none');
  }

  assert.match(text(await driver.call('search', { glob: '*.ts', pattern: 'x' }, 'none')), /^Refused/);
  assert.equal(text(await driver.call('search', { pattern: 'y', glob: '*.ts' }, 'none')), 'none');
  assert.equal(text(await drive('other').call('search', { pattern: 'x', glob: '*.ts' }, 'none')), 'none');
});

test('polling and plan updates may repeat', async () => {
  const driver = drive('f');
  for (let i = 0; i < REFUSE_AT + 3; i++) {
    assert.equal(text(await driver.call('bash_output', { job_id: 1 }, 'running')), 'running');
  }
});

/** A guard for a work chat, driven the same way. */
function driveWork(thread: string) {
  const loopGuardMiddleware = loopGuard('work') as unknown as { wrapToolCall: (request: unknown, handler: Handler) => Promise<ToolMessage> };
  let count = 0;

  return (name: string, args: object, result: string, status: 'success' | 'error' = 'success') =>
    loopGuardMiddleware.wrapToolCall(
      { toolCall: { name, args, id: `w${count}` }, runtime: { configurable: { thread_id: thread } } },
      async () => new ToolMessage({ content: result, tool_call_id: `w${count++}`, name, status })
    );
}

test('in a work chat the note comes at the third identical result and on every one after, and nothing is ever refused', async () => {
  const call = driveWork('w1');
  assert.equal(RUN_LIMITS.work.refuseAt, null);
  for (let i = 1; i < WARN_AT; i++) {
    assert.equal(text(await call('artifact_read', { id: 1 }, 'same text')), 'same text');
  }

  for (let i = WARN_AT; i <= 12; i++) {
    assert.match(text(await call('artifact_read', { id: 1 }, 'same text')), /same text[\s\S]*exact call \d+ times/);
  }
});

test('in a work chat an edit to a document starts the count over, and a failing one does not', async () => {
  const call = driveWork('w2');
  for (let i = 0; i < 2; i++) {
    await call('office_read', { path: 'a.docx' }, 'text');
  }

  await call('office_replace', { path: 'a.docx', find: 'x', replace: 'y' }, 'Replaced 1');
  for (let i = 0; i < 2; i++) {
    assert.equal(text(await call('office_read', { path: 'a.docx' }, 'text')), 'text');
  }

  for (let i = 1; i < WARN_AT; i++) {
    await call('office_replace', { path: 'a.docx', find: 'q', replace: 'z' }, 'Error: no match', 'error');
  }

  assert.match(text(await call('office_replace', { path: 'a.docx', find: 'q', replace: 'z' }, 'Error: no match', 'error')), /exact call 3 times/);
});

test('in a work chat, browsing and plan updates are never flagged', async () => {
  const call = driveWork('w3');
  for (const name of ['browser_snapshot', 'browser_click', 'browser_list_tabs', 'write_todos']) {
    for (let i = 0; i < 10; i++) {
      assert.equal(text(await call(name, { a: 1 }, 'same')), 'same', name);
    }
  }
});
