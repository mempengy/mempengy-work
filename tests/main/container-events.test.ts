// Stopping, time limits and failures of the event connection between the control plane and a user's container.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containerWith, joinContainer, startControlPlane, type TestControlPlane } from '../support/control-plane';
import { connectEvents, until } from '../support/event-socket';
import { runAsOwner } from '@mempengy/core/ownership';

/** Whether Alice's container says it runs this many chats. */
async function isRunning(server: Pick<TestControlPlane, 'hub'>, count: number): Promise<boolean> {
  const chats = await server.hub.runningChats('alice');

  return chats.length === count;
}

test('stopping a cold submission keeps the draft and never sends the message to the agent', async () => {
  const plane = await startControlPlane('events');
  await runAsOwner('alice', () =>
    plane.appDb.insertInto('threads').values({ id: 'chat', title: 'T', model: 'm', mode: 'work', created_at: 1, updated_at: 1 }).execute()
  );
  const call = (ownerId: string, channel: string) => plane.answer({ ownerId, channel, senderId: 'window', args: ['chat', 'draft', []] });
  const submitted = call('alice', 'chat:submit');
  await until(() => plane.started.length === 1);
  assert.equal(await call('bob', 'chat:submit'), 'notSent');
  await call('alice', 'agent:stop');
  assert.equal(await submitted, 'notSent');
  const container = await containerWith(plane.url, plane.started[0].joinToken);
  const events = connectEvents(plane.url, container.headers);
  await until(() => events.frames.some((frame) => frame.type === 'welcome'));
  assert.equal(events.calls().length, 0);
  assert.ok(plane.sent.every((event) => event.ownerId === 'alice'));
  assert.deepEqual(
    plane.sent.map((event) => (event.payload as { item: { event: { phase: string } } }).item.event.phase),
    ['session', 'ready']
  );
  events.socket.close();
});

test('a version mismatch retries the image once and reports the second refusal', async () => {
  const plane = await startControlPlane('events');
  const result = assert.rejects(callFor(plane, 'alice'), /image does not fit/);
  for (const index of [0, 1]) {
    await until(() => plane.started.length > index);
    await assert.rejects(plane.leases.join({ joinToken: plane.started[index].joinToken, protocolVersion: 99, imageVersion: 'old' }), /image does not fit/);
  }

  await result;
  assert.equal(plane.started.length, 2);
});

const callFor = (plane: TestControlPlane, ownerId: string, channel = 'files:tree') => plane.hub.call({ ownerId, senderId: 'window', channel, args: [] });

async function readyContainer(plane: TestControlPlane, ownerId: string) {
  const container = await joinContainer(plane, ownerId);
  const events = connectEvents(plane.url, container.headers);
  await until(() => events.frames.some((frame) => frame.type === 'welcome'));
  while (!(await plane.hub.isLive(ownerId))) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  return events;
}

test('a call that arrives while a container stops waits, and a new container answers it', async () => {
  const plane = await startControlPlane('events');
  const first = await readyContainer(plane, 'alice');
  plane.hub.stop('alice', 'idle');
  await until(() => first.frames.some((frame) => frame.type === 'stop'));
  assert.equal(await plane.hub.isLive('alice'), false, 'a call at rest does not go to a container that is stopping');

  const waiting = callFor(plane, 'alice');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(first.calls().length, 0);
  assert.equal(plane.started.length, 0);

  first.socket.close();
  await until(() => plane.started.length === 1);
  const next = await containerWith(plane.url, plane.started[0].joinToken);
  const second = connectEvents(plane.url, next.headers);
  await until(() => second.calls().length === 1);
  second.answer(second.calls()[0], 'tree');
  assert.equal(await waiting, 'tree');
});

test('a container that does not stop in time loses its lease all the same', async () => {
  const plane = await startControlPlane('events', { timing: { stopGraceMs: 50 } });
  const events = await readyContainer(plane, 'alice');
  plane.hub.stop('alice', 'upgrade');
  await until(() => events.socket.readyState === events.socket.CLOSED);
  assert.equal(await plane.leases.current('alice'), undefined);
});

test('a container is stopped after it has had nothing to do', async () => {
  let now = Date.now();
  const plane = await startControlPlane('events', { timing: { idleStopMs: 1000, now: () => now } });
  const events = await readyContainer(plane, 'alice');
  events.send({ type: 'status', runningChats: ['chat'], runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  await until(() => isRunning(plane, 1));
  now += 5000;
  await plane.hub.sweep();
  assert.ok(!events.frames.some((frame) => frame.type === 'stop'), 'a running chat keeps it');

  events.send({ type: 'status', runningChats: [], runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  await until(() => isRunning(plane, 0));
  now += 5000;
  await plane.hub.sweep();
  await until(() => events.frames.some((frame) => frame.type === 'stop'));
});

test('a call that takes too long is cancelled in the container', async () => {
  const plane = await startControlPlane('events', { timing: { callTimeoutMs: 100 } });
  const events = await readyContainer(plane, 'alice');
  await assert.rejects(callFor(plane, 'alice'), /took too long/);
  await until(() => events.frames.some((frame) => frame.type === 'cancel'));
});

test('a provisioner that fails fails the call and frees the lease', async () => {
  const provisioner = { id: 'broken', profiles: () => [], start: async () => Promise.reject(new Error('No room.')), stopAll: () => undefined };
  const plane = await startControlPlane('events', { provisioner });
  await assert.rejects(callFor(plane, 'alice'), /No room/);
  assert.equal(await plane.leases.current('alice'), undefined);
});

test('the control plane sweeps provisioner resources', async () => {
  let sweeps = 0;
  const provisioner = { id: 'stand-in', profiles: () => [], start: async () => undefined, stopAll: () => undefined, sweep: async () => void sweeps++ };
  const plane = await startControlPlane('events', { provisioner });

  await plane.sweep();
  assert.equal(sweeps, 1);
});

test('events are passed to windows in the order the container sent them, however long each takes to check', async (context) => {
  const plane = await startControlPlane('events');
  const events = await readyContainer(plane, 'alice');
  const touch = plane.leases.touch.bind(plane.leases);
  let asked = 0;
  // The database answers the first check after the second.
  context.mock.method(plane.leases, 'touch', async (...args: Parameters<typeof touch>) => {
    const isFirst = asked++ === 0;
    await new Promise((resolve) => setTimeout(resolve, isFirst ? 100 : 0));

    return touch(...args);
  });
  for (const sequence of [1, 2]) {
    events.send({ type: 'event', sequence, senderId: null, channel: 'library:changed', payload: sequence });
  }

  await until(() => events.frames.some((frame) => frame.type === 'received' && frame.sequence === 2));
  assert.deepEqual(
    plane.sent.filter((event) => event.channel === 'library:changed').map((event) => event.payload),
    [1, 2]
  );
});
