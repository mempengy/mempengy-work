import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE_PLACEMENT } from '@mempengy/core/container/placement';
import { createCalls, type CallDeps } from '@mempengy/core/container/runtime/calls';

/** Stands for any part of the container: making the calls asks them for nothing. */
const anything: unknown = new Proxy(() => anything, { get: (_target, name) => (name === 'then' ? undefined : anything) });

test('a container answers every call placed with it', () => {
  const calls = createCalls(anything as CallDeps, () => anything as never);
  const placed = Object.entries(CORE_PLACEMENT).filter(([, placement]) => placement === 'container' || placement === 'live');
  assert.deepEqual(
    placed.map(([channel]) => channel).filter((channel) => !calls[channel]),
    []
  );
});
