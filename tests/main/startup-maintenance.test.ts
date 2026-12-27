import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scheduleStartupTasks } from '@mempengy/core/startup-maintenance';

test('maintenance waits for quiet, samples again between tasks and never overlaps jobs', async (context) => {
  const { timers } = context.mock;
  timers.enable({ apis: ['setTimeout'] });
  const load = { idleSeconds: 0, constrained: false, busy: false };
  const calls: string[] = [];
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => (finish = resolve));
  const stop = scheduleStartupTasks(
    [
      {
        name: 'one',
        run: () => {
          calls.push('one');

          return pending;
        }
      },
      { name: 'two', run: () => calls.push('two') }
    ],
    () => load
  );
  timers.tick(3000);
  load.idleSeconds = 3;
  load.constrained = true;
  timers.tick(2000);
  assert.equal(calls.length, 0);
  load.idleSeconds = 6;
  timers.tick(5000);
  timers.tick(60000);
  assert.deepEqual(calls, ['one']);
  finish();
  await pending;
  load.busy = true;
  timers.tick(5000);
  assert.deepEqual(calls, ['one']);
  load.busy = false;
  timers.tick(5000);
  assert.deepEqual(calls, ['one', 'two']);
  stop();
});

test('constant input does not starve maintenance and shutdown cancels a pending retry', (context) => {
  const { timers } = context.mock;
  timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  const schedule = () => scheduleStartupTasks([{ name: 'local', run: () => calls.push('local') }], () => ({ idleSeconds: 0, busy: false, constrained: true }));
  const cancel = schedule();
  timers.tick(3000);
  cancel();
  schedule();
  timers.tick(3000);
  for (let i = 0; i < 8; i++) {
    timers.tick(5000);
  }

  assert.equal(calls.length, 0);
  timers.tick(5000);
  assert.deepEqual(calls, ['local']);
});

test('stopping during a job leaves no timer for the next one', async (context) => {
  const { timers } = context.mock;
  timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  const stop = scheduleStartupTasks(
    ['first', 'second'].map((name) => ({ name, run: () => calls.push(name) })),
    () => ({ idleSeconds: 5, constrained: false, busy: false })
  );
  timers.tick(3000);
  stop();
  await Promise.resolve();
  timers.tick(60000);
  assert.deepEqual(calls, ['first']);
});
