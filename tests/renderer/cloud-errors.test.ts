import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ipcErrorMessage, isTransientCloudError } from '@mempengy/ui/lib/errors';
import { notice, noticeText, notifyError, pushNotice, resetNoticeDedupe } from '@mempengy/ui/state/notice';

test('ipcErrorMessage translates raw cloud HTTP status codes into human copy', () => {
  assert.equal(ipcErrorMessage(new Error('Cloud request failed (502)'), 'Acme Cloud'), 'Acme Cloud is temporarily unreachable. Try again in a moment.');
  assert.equal(ipcErrorMessage(new Error('Cloud request failed (503)')), 'This cloud is temporarily unreachable. Try again in a moment.');
  assert.equal(ipcErrorMessage(new Error('Cloud request failed (429)')), 'Too many requests — wait a moment and try again.');
  assert.equal(ipcErrorMessage(new Error('Cloud request failed (403)')), 'You don’t have permission for this action.');
  assert.equal(ipcErrorMessage(new Error('Cloud request timed out'), 'Acme Cloud'), 'Acme Cloud took too long to respond. Try again.');
  assert.equal(ipcErrorMessage(new Error("Error invoking remote method 'x': Error: Plain failure")), 'Plain failure');
});

test('isTransientCloudError distinguishes transient blips from permanent errors', () => {
  assert.equal(isTransientCloudError(new Error('Cloud request failed (502)')), true);
  assert.equal(isTransientCloudError(new Error('Cloud request failed (504)')), true);
  assert.equal(isTransientCloudError(new Error('Cloud request timed out')), true);
  assert.equal(isTransientCloudError(new Error('Cloud request failed (403)')), false);
  assert.equal(isTransientCloudError(new Error('Validation failed')), false);
});

test('notifyError suppresses passive transient errors when cloud is offline and deduplicates bursts', () => {
  notice.value = null;
  resetNoticeDedupe();

  notifyError(new Error('Cloud request failed (503)'), { isPassive: true, isCloudOffline: true, cloudName: 'Acme Cloud' });
  assert.equal(notice.value, null);

  let retried = 0;
  notifyError(new Error('Cloud request failed (503)'), {
    isPassive: true,
    isCloudOffline: false,
    cloudName: 'Acme Cloud',
    retry: () => {
      retried++;
    }
  });
  assert.equal(noticeText(notice.peek()), 'Acme Cloud is temporarily unreachable. Try again in a moment.');
  const current = notice.peek();
  assert.ok(current && typeof current !== 'string' && current.action);

  // Pushing the exact same message during the burst window does not replace the notice object.
  pushNotice('Acme Cloud is temporarily unreachable. Try again in a moment.');
  assert.strictEqual(notice.peek(), current);

  // Clicking the retry action clears the notice and runs the retry callback.
  current.action.onClick();
  assert.equal(retried, 1);
  assert.equal(notice.peek(), null);
});
