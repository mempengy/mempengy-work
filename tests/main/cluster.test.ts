// Two servers on one Postgres: each is its own set of stores, leases, cluster and sessions, as two processes would have. Needs a
// disposable database (PENGY_TEST_POSTGRES).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { followOtherServers } from '@mempengy/core/boot/routing';
import { announceChanges, type AppUserContainer } from '@mempengy/core/boot/user';
import { UserContainers } from '@mempengy/core/boot/user-containers';
import { Changed } from '@mempengy/core/changes';
import { Cluster, Synced } from '@mempengy/core/cluster';
import { runAsOwner } from '@mempengy/core/ownership';
import { Shutdown } from '@mempengy/core/shutdown';
import { Settings } from '@mempengy/core/settings';
import { createDatabaseRuntimeStore } from '@mempengy/core/compute-store';
import { createComputeRuntime, createLinkPair, RuntimeRegistry } from '@mempengy/core/workspace/remote';
import { openAppDatabase } from '@mempengy/core/domains';
import { chatHandlers } from '@mempengy/core/ipc/chat';
import { forwardWorkspaceChannels } from '@mempengy/core/ipc/workspace-forwarding';
import type { Deps } from '@mempengy/core/ipc/types';
import { RunLeases } from '@mempengy/core/run-leases';
import { SessionStore, type Sink } from '@mempengy/core/sessions';
import { storageRegistry } from '@mempengy/core/storage';
import type { ChatDelta } from '@mempengy/shared/session';
import { databaseFor } from '../support/postgres';
import { storesOn } from '../support/stores';

const postgres = databaseFor('cluster');

async function openServer(nodeId: string, stopped: string[] = []) {
  const backend = await storageRegistry.openDatabase(postgres!);
  const appDb = await openAppDatabase(backend);
  const notifications = backend.notifications!;
  const { appData, threads, transcripts } = storesOn(appDb);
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
    appData,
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

test('the chats and settings one server changes are read again by the other', { skip: !postgres }, async () => {
  await storageRegistry.clearDatabase(postgres!);
  const first = await openServer('node-a');
  const second = await openServer('node-b');
  const dir = mkdtempSync(join(tmpdir(), 'cluster-settings-'));
  try {
    first.appData.threads.joinCluster(first.cluster);
    second.appData.threads.joinCluster(second.cluster);
    const openSettings = () => new Settings(dir, { available: () => false, encrypt: (text) => text, decrypt: (text) => text });
    // Each server has the local user's container open, as one that had served them would.
    const settingsOf = async (server: typeof first) => {
      const changes: number[] = [];
      const store = openSettings();
      const synced = { settings: new Synced(server.cluster, 'settings'), connectors: new Synced(server.cluster, 'connectors') };
      announceChanges(synced, 'local', { settings: store, mcp: { changed: new Changed() } });
      store.changed.on(() => changes.push(Date.now()));
      const containers = new UserContainers<AppUserContainer>(
        async (ownerId) =>
          ({
            ownerId,
            run: (work: () => unknown) => runAsOwner(ownerId, work),
            scope: { parts: { models: { settings: store } } }
          }) as unknown as AppUserContainer
      );
      await containers.of('local');
      followOtherServers(synced, containers, new Shutdown());

      return { store, changes };
    };

    const one = await settingsOf(first);
    const two = await settingsOf(second);
    // Listening starts in the background: make changes until one gets through.
    let thread = await first.threads.create(null, 'm');
    for (let i = 0; i < 40 && !second.threads.cached(thread.id); i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      thread = second.threads.cached(thread.id) ? thread : await first.threads.create(null, 'm');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    assert.equal(second.threads.cached(thread.id)?.model, 'm');

    await first.threads.setModel(thread.id, 'other-model');
    await waitFor(() => second.threads.cached(thread.id)?.model === 'other-model');
    assert.equal(second.threads.cached(thread.id)?.model, 'other-model');
    await first.threads.delete(thread.id);
    await waitFor(() => second.threads.cached(thread.id) === null);
    assert.equal(second.threads.cached(thread.id), null);

    // A user's settings: the second server has them open, the first changes them, and the second sees the new value.
    assert.deepEqual(two.store.disabledSkills, []);
    one.store.setDisabledSkills(['skill-a']);
    await waitFor(() => two.store.disabledSkills.length > 0);
    assert.deepEqual(two.store.disabledSkills, ['skill-a']);
    assert.ok(two.changes.length >= 1, 'what is built from the settings is told to rebuild');
    assert.equal(one.changes.length, 0, 'the change is not sent back to the server that made it');
  } finally {
    await first.close();
    await second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a request for a computer's files is passed to the server that holds the computer, bytes and failures included", { skip: !postgres }, async () => {
  await storageRegistry.clearDatabase(postgres!);
  const first = await openServer('node-a');
  const second = await openServer('node-b');
  try {
    const handlers = () => ({
      'files:read': (_sender: string, path: unknown) => {
        if (path === 'missing.txt') {
          throw new Error('No such file');
        }

        return { name: String(path), size: 3, mtime: 1, bytes: new Uint8Array([1, 2, 255]) };
      },
      'files:tree': () => ['a', 'b']
    });
    const deps = (server: typeof first, nodeFor: string | undefined) =>
      ({
        cluster: server.cluster,
        leases: server.leases,
        threads: { get: async () => ({ workspaceId: 'w' }) },
        runtimes: { nodeFor: () => nodeFor }
      }) as unknown as Deps;
    const held = handlers() as Record<string, (sender: string, ...args: unknown[]) => unknown>;
    forwardWorkspaceChannels(deps(first, undefined), held);
    const asked = handlers() as Record<string, (sender: string, ...args: unknown[]) => unknown>;
    forwardWorkspaceChannels(deps(second, 'node-a'), asked);

    // The first call may be sent before the other side listens: ask until it answers.
    let tree: unknown;
    for (let i = 0; i < 40 && !tree; i++) {
      tree = await Promise.race([asked['files:tree']('', 'chat-1'), new Promise((resolve) => setTimeout(resolve, 500))]);
    }

    assert.deepEqual(tree, ['a', 'b']);
    const read = (await asked['files:read']('', 'notes.txt', 'chat-1')) as { bytes: Uint8Array };
    assert.ok(read.bytes instanceof Uint8Array);
    assert.deepEqual([...read.bytes], [1, 2, 255]);
    await assert.rejects(Promise.resolve(asked['files:read']('', 'missing.txt', 'chat-1')), /No such file/);
  } finally {
    await first.close();
    await second.close();
  }
});

test('a file request that stays on this server, or cannot be passed on, says so', { skip: !postgres }, async () => {
  await storageRegistry.clearDatabase(postgres!);
  const first = await openServer('node-c');
  const second = await openServer('node-d');
  try {
    type Handlers = Record<string, (sender: string, ...args: unknown[]) => unknown>;
    const make = (): Handlers => ({
      'files:read': (_sender, path) => ({ name: String(path), size: 1, mtime: 1, bytes: new Uint8Array([7]) }),
      'files:upload': () => ({ path: 'p', size: 1 }),
      'files:tree': () => ['here'],
      'jobs:list': () => ['job-on-this-server'],
      'workspace:unrelated': () => 'untouched'
    });
    const deps = (server: typeof first, nodeFor: string | undefined, hasThread = true) =>
      ({
        cluster: server.cluster,
        leases: server.leases,
        threads: { get: async () => (hasThread ? { workspaceId: 'w' } : undefined) },
        runtimes: { nodeFor: () => nodeFor }
      }) as unknown as Deps;

    // The computer is connected here: the handler answers itself, with no call to another server.
    const local = make();
    forwardWorkspaceChannels(deps(first, undefined), local);
    assert.deepEqual(await local['files:tree']('', 'chat-1'), ['here']);
    assert.equal(local['workspace:unrelated']('', 'x'), 'untouched', 'a channel that is not a workspace channel is left as it was');

    // Not a thread id: nothing to look up, so it answers itself.
    const noThread = make();
    forwardWorkspaceChannels(deps(second, 'node-c'), noThread);
    assert.deepEqual(await noThread['files:tree']('', undefined), ['here']);
    assert.deepEqual(await noThread['files:tree']('', ''), ['here']);

    // A file too large to pass between servers is refused before it is sent, and says why.
    const asking = make();
    forwardWorkspaceChannels(deps(second, 'node-c'), asking);
    await assert.rejects(
      Promise.resolve(asking['files:upload']('', 'big.bin', new Uint8Array(30 * 1024 * 1024), 'chat-1')),
      /too large to pass between servers/
    );

    // Without a cluster nothing is wrapped.
    const alone = make();
    const original = alone['files:tree'];
    forwardWorkspaceChannels({ threads: {}, runtimes: {} } as unknown as Deps, alone);
    assert.equal(alone['files:tree'], original);
  } finally {
    await first.close();
    await second.close();
  }
});
