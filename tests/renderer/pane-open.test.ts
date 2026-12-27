import { test } from 'node:test';
import assert from 'node:assert/strict';

const stored = new Map<string, string>();
Object.assign(globalThis, {
  innerWidth: 1600,
  addEventListener: () => {},
  localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) }
});
const { focusPane, isPaneShown, paneOpen, setPane, setPaneFullWidth, isPaneFullWidth } = await import('../../src/renderer/src/layout');

test('a pane opened from outside it shows, whether or not its chat is focused', () => {
  focusPane('left');
  assert.equal(isPaneShown('right'), false);

  setPane('right', true);
  assert.equal(isPaneShown('right'), true);
  assert.equal(paneOpen.value, false, 'the focused chat keeps its own pane closed');

  setPane('left', true);
  assert.equal(paneOpen.value, true);
});

test('a chat is shown as it was left, and closing its pane ends full width', () => {
  stored.set('pengy.pane.remembered', '1');
  assert.equal(isPaneShown('remembered'), true);

  setPaneFullWidth('remembered', true);
  assert.equal(isPaneFullWidth('remembered'), true);
  setPane('remembered', false);
  assert.equal(isPaneFullWidth('remembered'), false);
  assert.equal(stored.get('pengy.pane.remembered'), '0');
});
