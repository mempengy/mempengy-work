import assert from 'node:assert/strict';
import { test } from 'node:test';
import { whenQuiet } from '../../src/renderer/src/lib/idle';

test('renderer idle jobs yield to typing and short frames, respect deadlines and cancel cleanly', (context) => {
  const { timers } = context.mock;
  timers.enable({ apis: ['setTimeout'] });
  const document = new EventTarget();
  const callbacks = new Map<number, IdleRequestCallback>();
  let id = 0;
  Object.assign(globalThis, {
    document,
    requestIdleCallback: (callback: IdleRequestCallback) => {
      callbacks.set(++id, callback);

      return id;
    },
    cancelIdleCallback: (key: number) => callbacks.delete(key)
  });
  const fire = (time: number, didTimeout = false) => {
    const callback = callbacks.get(id)!;
    callbacks.delete(id);
    callback({ didTimeout, timeRemaining: () => time });
  };

  const budgets: number[] = [];
  const run = (budget: number) => budgets.push(budget);
  whenQuiet(run);
  fire(1);
  assert.deepEqual(budgets, []);
  timers.tick(20);
  fire(10);
  assert.deepEqual(budgets, [10]);

  whenQuiet(run);
  document.dispatchEvent(new Event('keydown'));
  fire(20);
  assert.deepEqual(budgets, [10]);
  timers.tick(310);
  fire(0, true);
  assert.deepEqual(budgets, [10, 0]);

  const stop = whenQuiet(run);
  stop();
  assert.equal(callbacks.size, 0);
});
