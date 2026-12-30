// Who may be a user's container, and writes that happen once: the lease, joining, `replaced`, and the record of write IDs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ContainerLeases, JOIN_TOKEN_MS, LEASE_SILENCE_MS } from '@mempengy/core/container/control/leases';
import { recoverCutOffRuns } from '@mempengy/core/container/control/recovery';
import { ContainerRefusal } from '@mempengy/core/container/control/refusal';
import { createContainerOperations } from '@mempengy/core/container/control/writes';
import { CONTAINER_PROTOCOL_VERSION } from '@mempengy/core/container/protocol';
import { createDatabaseData } from '@mempengy/core/data/database';
import { createOperationReader } from '@mempengy/core/data/dispatcher';
import { CORE_OPERATIONS } from '@mempengy/core/data/operations';
import { DATA_INTERFACE_VERSION, decodeMessage, encodeMessage, type DataResponse } from '@mempengy/core/data/wire';
import type { CoreData } from '@mempengy/core/data/types';
import type { AppDb } from '@mempengy/core/domains';
import { runAsOwner, runUnscoped } from '@mempengy/core/ownership';
import { currentLease, runWithLease } from '@mempengy/core/run-lease-context';
import { openControlDatabase } from '../support/control-database';

const isOkOf = <Value>(value: Promise<{ isOk: Value }>) => value.then(({ isOk }) => isOk);
const isStartedOf = <Value>(value: Promise<{ isStarted: Value }>) => value.then(({ isStarted }) => isStarted);
const lengthOf = <Value>(value: Promise<{ length: Value }>) => value.then(({ length }) => length);

const HERE = { serverId: 'one', serverUrl: 'http://one' };
const THERE = { serverId: 'two', serverUrl: 'http://two' };

function clockedLeases(appDb: AppDb, recovered: string[] = []) {
  const clock = { time: 1_000_000 };
  const leases = new ContainerLeases(appDb, {
    orphanExitMs: 60_000,
    now: () => clock.time,
    recover: async (ownerId) => void recovered.push(ownerId)
  });

  return { leases, clock };
}

async function join(leases: ContainerLeases, ownerId: string, server = HERE) {
  const start = await leases.start(ownerId, server);
  assert.ok(start.isStarted);
  const answer = await leases.join({ joinToken: start.joinToken, protocolVersion: CONTAINER_PROTOCOL_VERSION, imageVersion: 'i' });

  return { answer, identity: await leases.identify(answer.credential) };
}

const refusedAs = (code: string) => (error: unknown) => error instanceof ContainerRefusal && error.code === code;

test('two servers on one database never both start a container for a user', async () => {
  const { appDb } = await openControlDatabase('control');
  const { leases } = clockedLeases(appDb);
  const starts = await Promise.all(Array.from({ length: 6 }, (_, i) => leases.start('alice', i % 2 ? HERE : THERE)));
  assert.equal(starts.filter((start) => start.isStarted).length, 1);
  assert.ok(starts.every((start) => start.epoch === 1));
});

test('a replaced lease cannot provision external resources', async () => {
  const { appDb } = await openControlDatabase('control');
  const { leases } = clockedLeases(appDb);
  const first = await leases.start('alice', HERE);
  assert.ok(first.isStarted);
  await leases.end('alice', first.epoch);
  const replacement = await leases.start('alice', THERE);
  assert.ok(replacement.isStarted);
  let isProvisioned = false;

  await assert.rejects(
    leases.provision({ ownerId: 'alice', containerId: first.containerId, epoch: first.epoch }, async () => void (isProvisioned = true)),
    refusedAs('replaced')
  );
  assert.equal(isProvisioned, false);
  await leases.provision({ ownerId: 'alice', containerId: replacement.containerId, epoch: replacement.epoch }, async () => void (isProvisioned = true));
  assert.equal(isProvisioned, true);
});

test('a new lease is not provisioned when the previous resources cannot be released', async () => {
  const { appDb } = await openControlDatabase('control');
  const leases = new ContainerLeases(appDb, {
    orphanExitMs: 60_000,
    recover: async () => undefined,
    release: async () => {
      throw new Error('pod could not be removed');
    }
  });
  const first = await leases.start('alice', HERE);
  assert.ok(first.isStarted);
  await leases.end('alice', first.epoch);
  await assert.rejects(leases.start('alice', HERE), /pod could not be removed/);
  assert.equal(await leases.current('alice'), undefined);
});

test('a join token works once, within two minutes, and only for the container it was made for', async () => {
  const { appDb } = await openControlDatabase('control');
  const { leases, clock } = clockedLeases(appDb);
  const request = (joinToken: string) => ({ joinToken, protocolVersion: CONTAINER_PROTOCOL_VERSION, imageVersion: 'i' });

  const first = await leases.start('alice', HERE);
  assert.ok(first.isStarted);
  const answer = await leases.join(request(first.joinToken));
  assert.equal(answer.ownerId, 'alice');
  assert.equal(answer.serverUrl, HERE.serverUrl);
  await assert.rejects(leases.join(request(first.joinToken)), refusedAs('bad_token'));
  await assert.rejects(leases.join(request('made up')), refusedAs('bad_token'));

  clock.time += LEASE_SILENCE_MS;
  const late = await leases.start('alice', HERE);
  assert.ok(late.isStarted);
  clock.time += JOIN_TOKEN_MS;
  await assert.rejects(leases.join(request(late.joinToken)), refusedAs('bad_token'));

  const stale = await leases.start('alice', HERE);
  assert.ok(stale.isStarted);
  await leases.end('alice', stale.epoch);
  await assert.rejects(leases.join(request(stale.joinToken)), refusedAs('replaced'));

  const stored = await runUnscoped(() => appDb.selectFrom('container_credentials').selectAll().execute());
  assert.ok(!JSON.stringify(stored).includes(answer.credential), 'a credential is kept as a hash');
});

test('a container of another protocol version is refused, and the lease is free for the next', async () => {
  const { appDb } = await openControlDatabase('control');
  const { leases } = clockedLeases(appDb);
  const start = await leases.start('alice', HERE);
  assert.ok(start.isStarted);
  await assert.rejects(leases.join({ joinToken: start.joinToken, protocolVersion: 99, imageVersion: 'i' }), refusedAs('version'));
  assert.ok(await isStartedOf(leases.start('alice', HERE)));
});

test('a lease ends after 30 seconds without a sign of life, and the older container is replaced', async () => {
  const { appDb } = await openControlDatabase('control');
  const recovered: string[] = [];
  const { leases, clock } = clockedLeases(appDb, recovered);
  const { identity, answer } = await join(leases, 'alice');

  clock.time += LEASE_SILENCE_MS - 1;
  await leases.touch(identity);
  clock.time += LEASE_SILENCE_MS - 1;
  assert.deepEqual(await leases.sweep(), []);
  clock.time += 1;
  recovered.length = 0;
  assert.deepEqual(await leases.sweep(), [{ ownerId: 'alice', epoch: 1 }]);
  assert.deepEqual(recovered, ['alice']);
  await assert.rejects(leases.identify(answer.credential), refusedAs('replaced'));
  assert.equal(await leases.touch(identity), false);

  const next = await join(leases, 'alice');
  assert.equal(next.identity.epoch, 2);
  await assert.rejects(leases.identify('made up'), refusedAs('bad_token'));
});

function operationsOf(appDb: AppDb, leases: ContainerLeases) {
  const stores = createDatabaseData(appDb) as unknown as CoreData;
  const reader = createOperationReader(CORE_OPERATIONS, stores);
  const ask = createContainerOperations({ appDb, leases, readerFor: async () => reader });

  return async (identity: Parameters<typeof ask>[1], operation: string, args: unknown[], writeId?: string) => {
    const request = encodeMessage({ version: DATA_INTERFACE_VERSION, operation, args, ...(writeId ? { writeId } : {}) });

    return decodeMessage(await ask(request, identity)) as DataResponse;
  };
}

const newWorkspace = (name: string) => [name];

async function workspaceNames(appDb: AppDb, ownerId: string) {
  const rows = await runAsOwner(ownerId, () => appDb.selectFrom('workspaces').select('name').execute());

  return rows.map((row) => row.name);
}

test('a write sent again is answered as before and not done again, and its ID cannot carry another request', async () => {
  const { appDb } = await openControlDatabase('control');
  const { leases } = clockedLeases(appDb);
  const ask = operationsOf(appDb, leases);
  const { identity } = await join(leases, 'alice');
  const writeId = randomUUID();

  const answers = await Promise.all([1, 2, 3].map(() => ask(identity, 'projects.createWorkspace', newWorkspace('Plans'), writeId)));
  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(answers[2], answers[0]);
  assert.equal(answers[0].isOk, true);
  assert.deepEqual(await workspaceNames(appDb, 'alice'), ['Plans']);

  const other = await ask(identity, 'projects.createWorkspace', newWorkspace('Other'), writeId);
  assert.equal(other.isOk, false);
  assert.match(other.isOk ? '' : other.error.message, /another request/);

  // Another user's container may use the same ID for a write of its own.
  const bob = await join(leases, 'bob');
  assert.equal(await isOkOf(ask(bob.identity, 'projects.createWorkspace', newWorkspace('Plans'), writeId)), true);
});

test('an old epoch changes and reads nothing', async () => {
  const { appDb } = await openControlDatabase('control');
  const { leases } = clockedLeases(appDb);
  const ask = operationsOf(appDb, leases);
  const old = await join(leases, 'alice');
  await leases.end('alice', 1);
  await join(leases, 'alice');

  await assert.rejects(ask(old.identity, 'projects.createWorkspace', newWorkspace('Late'), randomUUID()), refusedAs('replaced'));
  await assert.rejects(ask(old.identity, 'projects.tree', []), refusedAs('replaced'));
  assert.deepEqual(await workspaceNames(appDb, 'alice'), []);
});

test('container operations use the container fence rather than a request or ambient run lease', async () => {
  const { appDb } = await openControlDatabase('control');
  const { leases } = clockedLeases(appDb);
  const { identity } = await join(leases, 'alice');
  const stores = createDatabaseData(appDb) as unknown as CoreData;
  const create = stores.projects.createWorkspace.bind(stores.projects);
  stores.projects.createWorkspace = async (name) => {
    assert.equal(currentLease(), undefined);

    return create(name);
  };

  const reader = createOperationReader(CORE_OPERATIONS, stores);
  const ask = createContainerOperations({ appDb, leases, readerFor: async () => reader });
  const request = encodeMessage({
    version: DATA_INTERFACE_VERSION,
    operation: 'projects.createWorkspace',
    args: newWorkspace('Plans'),
    writeId: randomUUID(),
    lease: { threadId: 'other-chat', epoch: 999 }
  });
  const answer = await runWithLease({ threadId: 'ambient-chat', epoch: 123 }, () => ask(request, identity));
  assert.equal((decodeMessage(answer) as DataResponse).isOk, true);
  assert.deepEqual(await workspaceNames(appDb, 'alice'), ['Plans']);
});

test('an operation that fails leaves nothing behind, and its ID is free', async () => {
  const { appDb } = await openControlDatabase('control');
  const { leases } = clockedLeases(appDb);
  const { identity } = await join(leases, 'alice');
  let failuresLeft = 1;
  const stores = createDatabaseData(appDb) as unknown as CoreData;
  const create = stores.projects.createWorkspace.bind(stores.projects);
  stores.projects.createWorkspace = async (name) => {
    const made = await create(name);
    if (failuresLeft-- > 0) {
      throw new Error('failed after writing');
    }

    return made;
  };

  const reader = createOperationReader(CORE_OPERATIONS, stores);
  const ask = createContainerOperations({ appDb, leases, readerFor: async () => reader });
  const request = encodeMessage({
    version: DATA_INTERFACE_VERSION,
    operation: 'projects.createWorkspace',
    args: newWorkspace('Plans'),
    writeId: randomUUID()
  });
  assert.equal((decodeMessage(await ask(request, identity)) as DataResponse).isOk, false);
  assert.deepEqual(await workspaceNames(appDb, 'alice'), []);
  assert.equal((decodeMessage(await ask(request, identity)) as DataResponse).isOk, true);
  assert.deepEqual(await workspaceNames(appDb, 'alice'), ['Plans']);
});

test('answers are kept while the lease lasts, and at least an hour', async () => {
  const { appDb } = await openControlDatabase('control');
  const { leases, clock } = clockedLeases(appDb);
  const { identity } = await join(leases, 'alice');
  const stores = createDatabaseData(appDb) as unknown as CoreData;
  const reader = createOperationReader(CORE_OPERATIONS, stores);
  const ask = createContainerOperations({ appDb, leases, readerFor: async () => reader, now: () => clock.time });
  await ask(
    encodeMessage({ version: DATA_INTERFACE_VERSION, operation: 'projects.createWorkspace', args: newWorkspace('A'), writeId: randomUUID() }),
    identity
  );
  const kept = () => runUnscoped(() => appDb.selectFrom('container_writes').select('write_id').execute());

  for (let i = 0; i < 2 * 60 * 3; i++) {
    clock.time += LEASE_SILENCE_MS - 1;
    await leases.touch(identity);
  }

  await leases.sweep();
  assert.equal(await lengthOf(kept()), 1, 'kept past the hour while the lease lasts');
  await leases.end('alice', 1);
  await leases.sweep();
  assert.equal(await lengthOf(kept()), 0);
});

test('runs that were cut off are ended, for this user only', async () => {
  const { appDb } = await openControlDatabase('control');
  const stores = createDatabaseData(appDb);
  for (const ownerId of ['alice', 'bob']) {
    await runAsOwner(ownerId, async () => {
      const id = `${ownerId}s-chat`;
      await appDb.insertInto('threads').values({ id, title: 'T', model: 'm', mode: 'work', created_at: 1, updated_at: 1 }).execute();
      await stores.transcripts.append(id, { kind: 'event', json: JSON.stringify({ type: 'run_start', threadId: id }), at: 1 });
    });
  }

  assert.deepEqual(await recoverCutOffRuns(appDb, stores, 'alice'), ['alices-chat']);
  assert.deepEqual(await recoverCutOffRuns(appDb, stores, 'alice'), []);
  assert.deepEqual(await recoverCutOffRuns(appDb, stores, 'bob'), ['bobs-chat']);
});
