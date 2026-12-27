import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CURSOR_DRAG_MS, CURSOR_MOVE_MS, CURSOR_PAINTER } from '@mempengy/core/agent-cursor';

test('the cursor script parses and draws', () => {
  const calls: string[] = [];
  const context = new Proxy({} as Record<string, unknown>, {
    get: (_target, name) => (name === 'measureText' ? () => ({ width: 10 }) : () => calls.push(String(name))),
    set: () => true
  });
  const frames: ((now: number) => void)[] = [];
  const createCursor = new Function('window', 'requestAnimationFrame', `${CURSOR_PAINTER}; return createCursor`)(
    { devicePixelRatio: 1 },
    (frame: (now: number) => void) => frames.push(frame)
  );
  const cursor = createCursor({ getContext: () => context });
  cursor.move(100, 100, 10, 10, 'Dragging', true, false);
  cursor.place(100, 100, 60, 60);
  cursor.press();
  frames[0](performance.now() + 1000);
  assert.ok(calls.includes('fill') && calls.includes('fillText'));
});

test('the cursor is quick enough for stacked actions', () => {
  // Only the first press of a turn waits for a glide, and a drag waits for two: these keep a run of clicks and drags brisk.
  assert.ok(CURSOR_MOVE_MS <= 150, `a glide takes ${CURSOR_MOVE_MS} ms`);
  assert.ok(CURSOR_DRAG_MS <= 400, `a drag's glide takes ${CURSOR_DRAG_MS} ms`);
  assert.ok(CURSOR_MOVE_MS >= 80, 'a glide shorter than this reads as a jump, not as movement');
});
