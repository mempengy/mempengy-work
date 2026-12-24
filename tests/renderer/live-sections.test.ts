// Two chats can write documents at once: each keeps the section it is writing on screen until its own work is over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentEvent } from '../../src/shared/events';

(globalThis as { window?: unknown }).window = {
  pengy: { invoke: async (channel: string) => (channel === 'chat:snapshot' ? { seq: 0, state: stateOf(null) } : []), on: () => () => {} }
};
Object.assign(globalThis, { innerWidth: 1400, addEventListener: () => {}, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });

const { liveSections, onDelta, ensureLoaded, stateOf } = await import('../../src/renderer/src/agent');

const send = (threadId: string, event: Partial<AgentEvent>) =>
  onDelta({ threadId, seq: 0, at: 0, transient: true, item: { kind: 'event', event: event as AgentEvent } });

test('a chat that ends its run leaves the live section of the other chat', async () => {
  await ensureLoaded('right');
  send('left', { type: 'artifact_draft', heading: 'Risks', markdown: 'One' });
  send('right', { type: 'artifact_draft', heading: 'Plan', markdown: 'Two' });
  assert.deepEqual([liveSections.value.left?.markdown, liveSections.value.right?.markdown], ['One', 'Two']);
  onDelta({ threadId: 'right', seq: 1, at: 0, item: { kind: 'event', event: { type: 'error', message: 'Stopped' } as AgentEvent } });
  assert.deepEqual([liveSections.value.left?.markdown, liveSections.value.right], ['One', undefined]);
});
