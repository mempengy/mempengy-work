import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamNormalizer, ThreadStream } from '@mempengy/core/agent/streaming/stream-normalizer';
import type { AgentEvent } from '@mempengy/shared/events';
import { NOT_SAVED, TRANSIENT } from '@mempengy/core/session-events';

test('what a call writes about its computer starting reaches the window, and is shown once and not saved', () => {
  const events: AgentEvent[] = [];
  const normalizer = new StreamNormalizer({ limit: 1000, thread: new ThreadStream(), emit: (event) => events.push(event) });

  normalizer.accept([[], 'custom', { workspaceStatus: { phase: 'starting', at: 5 } }] as never);
  normalizer.accept([[], 'custom', { workspaceStatus: { phase: 'failed', detail: 'over quota', at: 9 } }] as never);

  assert.deepEqual(events, [
    { type: 'workspace_status', phase: 'starting', at: 5 },
    { type: 'workspace_status', phase: 'failed', detail: 'over quota', at: 9 }
  ]);
  assert.equal(NOT_SAVED.has('workspace_status'), true);
  assert.equal(TRANSIENT.has('workspace_status'), true);
});
