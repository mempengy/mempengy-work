import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canTakeEdit, dropIncoming, receiveFile, showIncoming, type FileSlots } from '../../src/renderer/src/components/office/file-slots';

const copy = (version: number, epoch = version) => ({ version, epoch });
const open = (version: number): FileSlots<ReturnType<typeof copy>> => ({ shown: copy(version), incoming: null });

test('the first file goes straight on screen', () => {
  assert.deepEqual(receiveFile({ shown: null, incoming: null }, copy(1), true), open(1));
});

test('a newer file loads behind the one on screen, then takes over', () => {
  const loading = receiveFile(open(1), copy(2), true);
  assert.deepEqual(loading, { shown: copy(1), incoming: copy(2) });
  assert.deepEqual(showIncoming(loading, 2), open(2));
});

test('a file that cannot swap takes the screen at once', () => {
  assert.deepEqual(receiveFile(open(1), copy(2), false), open(2));
});

test('of two redos in a row only the later one takes over', () => {
  const loading = receiveFile(receiveFile(open(1), copy(2), true), copy(3), true);
  assert.deepEqual(showIncoming(loading, 2), loading);
  assert.deepEqual(showIncoming(loading, 3), open(3));
});

test('a file that will not open leaves the one on screen', () => {
  assert.deepEqual(dropIncoming(receiveFile(open(1), copy(2), true), 2), open(1));
});

test('an edit is not prepared on an editor the store has moved past', () => {
  assert.equal(canTakeEdit(open(1), 1), true);
  assert.equal(canTakeEdit(open(1), 2), false);
  assert.equal(canTakeEdit(receiveFile(open(1), copy(2), true), 2), false);
  assert.equal(canTakeEdit({ shown: null, incoming: null }, 1), false);
});
