import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shutdown } from '../../src/main/shutdown';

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
