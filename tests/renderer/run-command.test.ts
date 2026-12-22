import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as { window?: unknown }).window ??= {};
const { runCommand } = await import('../../src/renderer/src/components/office/run-command');
const { notice } = await import('../../src/renderer/src/state/notice');

beforeEach(() => (notice.value = null));

test('a command that works says nothing', async () => {
  assert.equal(await runCommand(Promise.resolve({ ok: true })), true);
  assert.equal(await runCommand(Promise.resolve()), true);
  assert.equal(notice.value, null);
});

test('a refused command and a broken one both tell the user why', async () => {
  assert.equal(await runCommand(Promise.resolve({ ok: false, failure: { code: 'sheet-protected', message: 'The sheet is protected.' } })), false);
  assert.match(notice.value ?? '', /The sheet is protected\./);
  assert.equal(await runCommand(Promise.reject(new Error('worker gone'))), false);
  assert.match(notice.value ?? '', /worker gone/);
});

test('a command the user stopped is not a failure to report', async () => {
  assert.equal(await runCommand(Promise.resolve({ ok: false, failure: { code: 'aborted', message: 'Aborted' } })), false);
  assert.equal(notice.value, null);
});
