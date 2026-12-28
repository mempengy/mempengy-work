// Two servers on one Postgres: each is its own set of stores, leases, cluster and sessions, as two processes would have. Needs a
// disposable database (PENGY_TEST_POSTGRES).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cluster } from '@mempengy/core/cluster';
import { createDatabaseRuntimeStore } from '@mempengy/core/compute-store';
import { createComputeRuntime, createLinkPair, RuntimeRegistry } from '@mempengy/core/workspace/remote';
import { ThreadStore } from '@mempengy/core/db';
import { openAppDatabase } from '@mempengy/core/domains';
import { chatHandlers } from '@mempengy/core/ipc/chat';
import type { Deps } from '@mempengy/core/ipc/types';
import { RunLeases } from '@mempengy/core/run-leases';
import { SessionStore, type Sink } from '@mempengy/core/sessions';
import { storageRegistry } from '@mempengy/core/storage';
import { TranscriptStore } from '@mempengy/core/transcript-store';
import type { ChatDelta } from '@mempengy/shared/session';
import { databaseFor } from '../support/postgres';

const postgres = databaseFor('cluster');

async function openServer(nodeId: string, stopped: string[] = []) {
  const backend = await storageRegistry.openDatabase(postgres!);
  const appDb = await openAppDatabase(backend);
  const notifications = backend.notifications!;
  const threads = new ThreadStore(appDb);
  const transcripts = new TranscriptStore(appDb, threads);
  const leases = new RunLeases(appDb, { holderId: nodeId });
  const cluster = new Cluster(appDb, notifications, { nodeId, onFailure: (failure) => assert.fail(failure.message) });
  const sessions = new SessionStore(threads, transcripts, undefined, leases);
  sessions.joinCluster(cluster);
  const runs = { stop: async (threadId: string) => void stopped.push(`${nodeId}:${threadId}`) };
  const handlers = chatHandlers({ sessions, leases, cluster, runs, jobs: {}, submission: {}, sinkFor: () => ({}) } as unknown as Deps) as Record<
    string,
    (event: unknown, ...args: unknown[]) => Promise<unknown>
  >;
  const received: ChatDelta[] = [];
  const sink: Sink = { send: (delta) => received.push(JSON.parse(JSON.stringify(delta))), alive: () => true };

  return {
    nodeId,
    threads,
    transcripts,
    leases,
    cluster,
    sessions,
    handlers,
    received,
    sink,
    close: async () => {
      await cluster.close();
      await notifications.close();
      await appDb.destroy();
    }
  };
}

const waitFor = async (isDone: () => boolean) => {
  for (let i = 0; i < 100 && !isDone(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

test('a server answers a call from another, long answers and failures included', { skip: !postgres }, async () => {
  await storageRegistry.clearDatabase(postgres!);
  const first = await openServer('node-a');
  const second = await openServer('node-b');
  try {
    first.cluster.serve(async (method, args, ownerId) => {
      if (method === 'fail') {
        throw new Error('nope');
      }

      return { method, args, ownerId, filler: 'x'.repeat(20_000) };
    });
    // Listening starts in the background: ask until it answers.
    let answer: { ownerId: string; filler: string } | undefined;
    for (let i = 0; i < 40 && !answer; i++) {
      answer = await Promise.race([
        second.cluster.call('node-a', 'echo', [1, 'two'], 'local') as Promise<typeof answer>,
        new Promise<undefined>((resolve) => setTimeout(resolve, 500))
      ]);
    }

    assert.equal(answer?.ownerId, 'local');
    assert.equal(answer?.filler.length, 20_000);
    await assert.rejects(second.cluster.call('node-a', 'fail', [], 'local'), /nope/);
  } finally {
    await first.close();
    await second.close();
  }
});

test('a chat run on one server is seen live on the other, and steered through the server that runs it', { skip: !postgres }, async () => {
  await storageRegistry.clearDatabase(postgres!);
  const stopped: string[] = [];
  const first = await openServer('node-a', stopped);
  const second = await openServer('node-b', stopped);
  try {
    const thread = await first.threads.create(null, 'm');
    const id = thread.id;
    second.sessions.attach(second.sink);
    // Wait until the second server's listeners are up: an event on the first must reach it.
    const lease = await first.leases.hold(id, () => undefined);
    for (let i = 0; i < 40 && second.received.length === 0; i++) {
      first.sessions.emit(id, { type: 'run_start', threadId: id });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    first.sessions.emit(id, { type: 'token', ns: [], text: 'hello' });
    await waitFor(() => second.received.some((delta) => delta.item.kind === 'event' && delta.item.event.type === 'token'));
    const seen = second.received.filter((delta) => !delta.transient).map((delta) => delta.seq);
    assert.ok(seen.length >= 2);
    assert.deepEqual(
      seen,
      [...seen].sort((left, right) => left - right)
    );
    assert.ok(seen[0] >= 2 ** 24, 'numbers start above the lease epoch floor, so a new holder always counts higher');

    // The second server asks the first for the live chat, which is in no log yet.
    const snapshot = (await second.handlers['chat:snapshot']({}, id)) as { state: { status: string }; seq: number };
    assert.equal(snapshot.state.status, 'running');
    assert.ok(snapshot.seq >= seen.at(-1)!);

    // A stop that lands on the second server is carried out by the first.
    await second.handlers['agent:stop']({}, id);
    assert.deepEqual(stopped, [`node-a:${id}`]);

    // After the run, a stop is local again.
    await lease.release();
    await second.handlers['agent:stop']({}, id);
    assert.deepEqual(stopped, [`node-a:${id}`, `node-b:${id}`]);

    // The second server takes the chat over: its numbers are above everything the first used.
    const before = Math.max(...seen);
    await second.leases.hold(id, () => undefined);
    second.sessions.emit(id, { type: 'token', ns: [], text: 'again' });
    const mine = second.received.at(-1)!;
    assert.ok(mine.seq > before);
  } finally {
    await first.close();
    await second.close();
  }
});

test('a computer connected to one server is known to the other, and the run of its owner starts where it is connected', { skip: !postgres }, async () => {
  await storageRegistry.clearDatabase(postgres!);
  const backendA = await storageRegistry.openDatabase(postgres!);
  const dbA = await openAppDatabase(backendA);
  const backendB = await storageRegistry.openDatabase(postgres!);
  const dbB = await openAppDatabase(backendB);
  const first = new RuntimeRegistry({ graceMs: 100 }, createDatabaseRuntimeStore(dbA));
  const second = new RuntimeRegistry({ graceMs: 100 }, createDatabaseRuntimeStore(dbB));
  const dataDir = mkdtempSync(join(tmpdir(), 'cluster-compute-'));
  try {
    await first.bindNode('node-a', () => undefined);
    await second.bindNode('node-b', () => undefined);
    const { runtimeId, credential } = await first.issue('alice', 'laptop');
    const record = (await first.authenticate(credential))!;
    const compute = createComputeRuntime({ dataDir, runtimeId });
    const [near, far] = createLinkPair();
    first.accept(record, near);
    compute.runtime.attach(far);
    await waitFor(() => first.runtimeFor('alice')?.isConnected === true);
    await new Promise((resolve) => setTimeout(resolve, 200));

    // The second server learns of the computer and where it is connected.
    await second.refresh();
    assert.equal(second.nodeFor('alice'), 'node-a');
    assert.equal(first.nodeFor('alice'), undefined, 'where it is connected, a run starts here');
    assert.equal(second.nodeFor('bob'), undefined, 'someone with no computer runs here');
    assert.equal(second.list('alice')[0]?.isConnected, true);

    // It drops: the record no longer names a server, so nobody sends runs there.
    far.close();
    await waitFor(() => first.runtimeFor('alice')?.isConnected === false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await second.refresh();
    assert.equal(second.nodeFor('alice'), undefined);

    // A restarted server clears what its earlier self left behind, and a removed computer goes from the other's list.
    await second.revoke(runtimeId, 'alice');
    await first.refresh();
    assert.equal(first.list('alice').length, 0);
    compute.runtime.stop();
    compute.jobs.killAll();
  } finally {
    first.revokeAll();
    second.revokeAll();
    await dbA.destroy();
    await dbB.destroy();
  }
});
