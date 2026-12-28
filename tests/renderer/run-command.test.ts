import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as { window?: unknown; innerWidth?: number; addEventListener?: unknown; localStorage?: unknown };
page.window ??= {};
page.innerWidth ??= 1200;
page.addEventListener ??= () => undefined;
page.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
const { runCommand } = await import('@mempengy/features/office/window/run-command');
const { notice, noticeText } = await import('@mempengy/ui/state/notice');

beforeEach(() => (notice.value = null));

test('a command that works says nothing', async () => {
  assert.equal(await runCommand(Promise.resolve({ ok: true })), true);
  assert.equal(await runCommand(Promise.resolve()), true);
  assert.equal(notice.value, null);
});

test('a refused command and a broken one both tell the user why', async () => {
  assert.equal(await runCommand(Promise.resolve({ ok: false, failure: { code: 'sheet-protected', message: 'The sheet is protected.' } })), false);
  assert.match(noticeText(notice.value) ?? '', /The sheet is protected\./);
  assert.equal(await runCommand(Promise.reject(new Error('worker gone'))), false);
  assert.match(noticeText(notice.value) ?? '', /worker gone/);
});

test('a command the user stopped is not a failure to report', async () => {
  assert.equal(await runCommand(Promise.resolve({ ok: false, failure: { code: 'aborted', message: 'Aborted' } })), false);
  assert.equal(notice.value, null);
});
