import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shutdown } from '@mempengy/core/shutdown';

test('what was made last is shut down first, once, and a failure does not stop the rest', async (context) => {
  const warnings = context.mock.method(console, 'warn', () => undefined);
  const shutdown = new Shutdown();
  const order: string[] = [];
  shutdown.add('database', () => order.push('database'));
  shutdown.add('jobs', () => {
    throw new Error('stuck');
  });
  shutdown.add('connectors', () => Promise.reject(new Error('gone')));
  shutdown.add('features', () => order.push('features'));
  await shutdown.run();
  await shutdown.run();
  assert.deepEqual(order, ['features', 'database']);
  assert.deepEqual(
    warnings.mock.calls.map((call) => String(call.arguments[0])),
    ['[shutdown] connectors:', '[shutdown] jobs:']
  );
});

test('a stalled connector leaves time to flush transcripts and close the database', async (context) => {
  const warnings = context.mock.method(console, 'warn', () => undefined);
  const shutdown = new Shutdown(10);
  const order: string[] = [];
  shutdown.add('database', () => order.push('database'));
  shutdown.add('transcripts', async () => {
    await Promise.resolve();
    order.push('transcripts');
  });
  shutdown.add('connectors', () => new Promise<void>(() => {}));

  await shutdown.run();

  assert.deepEqual(order, ['transcripts', 'database']);
  assert.equal(warnings.mock.callCount(), 1);
  assert.match(String(warnings.mock.calls[0].arguments[0]), /connectors took longer than 10 ms/);
});
