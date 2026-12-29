// A server that shuts down while a turn is being got ready or recorded waits for it, so that nothing is written to a closed database.
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { SnapshotStore } from '@mempengy/core/snapshots';
import { TwoUsers, waitUntil } from '../support/two-users';

/** Takes this long, far more than the rest of a shutdown, so that a shutdown that does not wait closes the database first. */
const SLOW_MS = 700;

describe('shutting down while a turn is under way', () => {
  let server: TwoUsers;

  before(async () => {
    server = await TwoUsers.start();
    await server.useOwnProvider('alice');
  });

  after(() => server.close());

  /** Sends a message, shuts the server down while the given snapshot of the folder is being taken, and reports what was logged. */
  async function shutDownDuringSnapshot(slowCall: number) {
    let calls = 0;
    const progress = { hasStarted: false, hasFinished: false };
    mock.method(SnapshotStore.prototype, 'track', async () => {
      const call = ++calls;
      if (call === slowCall) {
        progress.hasStarted = true;
        await sleep(SLOW_MS);
        progress.hasFinished = true;
      }

      return `tree-${call}`;
    });
    mock.method(SnapshotStore.prototype, 'diff', async () => ({ files: [], additions: 0, deletions: 0, truncated: false }));
    const warnings = mock.method(console, 'warn', () => {});
    const threadId = await server.createThread('alice', 'Shutting down');
    const sentBefore = server.outside.sent.length;
    assert.equal(await server.call('alice', 'chat:submit', threadId, 'hello', []), 'sent');
    await waitUntil(() => progress.hasStarted, 'the snapshot is being taken');

    await server.core.shutdown();
    const hadFinished = progress.hasFinished;
    await sleep(SLOW_MS);

    return {
      hadFinished,
      asked: server.outside.sent.slice(sentBefore).filter((request) => request.url.endsWith('/chat/completions')),
      logged: warnings.mock.calls.map((call) => call.arguments.map(String).join(' ')).join('\n')
    };
  }

  it('waits for the end of a turn to be recorded', async () => {
    // The first snapshot is of the folder before the turn, the second of the folder after it.
    const { hadFinished, logged } = await shutDownDuringSnapshot(2);

    assert.ok(hadFinished, 'the shutdown waited for the snapshot');
    assert.doesNotMatch(logged, /Could not record|destroyed/);
  });

  it('waits for a run being got ready, and does not send it to the model', async () => {
    await server.restart();
    const { hadFinished, asked, logged } = await shutDownDuringSnapshot(1);

    assert.ok(hadFinished, 'the shutdown waited for the snapshot');
    assert.deepEqual(asked, []);
    assert.doesNotMatch(logged, /Could not record|destroyed/);
  });
});
