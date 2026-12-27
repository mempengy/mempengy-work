import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workerModelHooks } from '@mempengy/features/worker/server/build-model';
import { ORCHESTRATOR_OFF, type Orchestrator } from '@mempengy/shared/ipc/settings';

const workers = { get: (threadId: string) => (threadId === 'worker' ? ({} as never) : undefined) };
const on: Orchestrator = { isOn: true, design: 'p:design', build: 'p:build', explore: '' };

test('a worker runs on Build while Orchestrator is on, and other chats are left alone', () => {
  const { options } = workerModelHooks(workers, () => on);
  assert.deepEqual(options?.('worker'), { model: 'p:build' });
  assert.equal(options?.('chat'), undefined);
});

test('with no Build model of its own a worker runs on Design, and with Orchestrator off on the single model', () => {
  let orchestrator: Orchestrator = { ...on, build: '' };
  const { options } = workerModelHooks(workers, () => orchestrator);
  assert.deepEqual(options?.('worker'), { model: 'p:design' });
  // Read at each run, so a later message follows the setting as it is then.
  orchestrator = ORCHESTRATOR_OFF;
  assert.equal(options?.('worker'), undefined);
});
