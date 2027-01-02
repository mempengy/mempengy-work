// Two control-plane servers on one database (docs/container-contract.md): a window may be connected to one and the user's container to
// the other, and nothing the user does notices.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { BusEventHub, InMemoryEventBus } from '../../apps/server/src/state/event-bus';
import { OAuthCallbackHub } from '@mempengy/core/agent/mcp/mcp-auth';
import { PREPARE_CHAT_CHANNEL } from '@mempengy/core/container/protocol';
import { runAsOwner, runUnscoped } from '@mempengy/core/ownership';
import { containerWith, startTwoServers, type TestControlPlane } from '../support/control-plane';
import { connectEvents, until } from '../support/event-socket';

type Server = Awaited<ReturnType<typeof startTwoServers>>['one'];

const ask = <Result>(server: Server | TestControlPlane, ownerId: string, channel: string, ...args: unknown[]) =>
  server.answer({ ownerId, senderId: 'window-on-two', channel, args }) as Promise<Result>;

/** Alice's container, connected to the first server because a call was made there. */
async function containerOnOne(one: Server) {
  const first = one.answer({ ownerId: 'alice', senderId: 'window-on-one', channel: 'files:tree', args: ['chat'] });
  await until(() => one.started.length === 1);
  const container = await containerWith(one.url, one.started[0].joinToken);
  const events = connectEvents(one.url, container.headers);
  await until(() => events.calls().length === 1);
  events.answer(events.calls()[0], 'tree');
  assert.equal(await first, 'tree');

  return { ...events, headers: container.headers };
}

/** Whether Alice's container says it runs this many chats. */
async function isRunning(server: Pick<TestControlPlane, 'hub'>, count: number): Promise<boolean> {
  const chats = await server.hub.runningChats('alice');

  return chats.length === count;
}

test('a call made on one server is answered by the container another holds, with its bytes and its error', async () => {
  const { one, two } = await startTwoServers('servers');
  const events = await containerOnOne(one);

  const answered = ask<{ bytes: Uint8Array }>(two, 'alice', 'files:read', 'chat', 'a.bin');
  await until(() => events.calls().length === 2);
  const call = events.calls()[1];
  assert.deepEqual([call.channel, call.senderId], ['files:read', 'window-on-two']);
  events.send({ type: 'answer', id: call.id, isOk: true, value: { bytes: { $bytes: Buffer.from([0, 255]).toString('base64') } } });
  assert.deepEqual(await answered, { bytes: new Uint8Array([0, 255]) });

  const failed = ask(two, 'alice', 'files:read', 'chat', 'gone');
  await until(() => events.calls().length === 3);
  events.send({ type: 'answer', id: events.calls()[2].id, isOk: false, error: { name: 'Error', message: 'No such file' } });
  await assert.rejects(failed, /No such file/);
  assert.equal(two.started.length, 0, 'the other server started a container of its own');
  events.socket.close();
});

test('a cancel crosses servers to the container', async () => {
  const { one, two } = await startTwoServers('servers');
  const events = await containerOnOne(one);

  const controller = new AbortController();
  const cancelled = two.hub.call({ ownerId: 'alice', senderId: 'window-on-two', channel: 'files:read', args: ['chat', 'slow'], signal: controller.signal });
  await until(() => events.calls().length === 2);
  controller.abort();
  await assert.rejects(cancelled, /cancelled/);
  await until(() => events.frames.some((frame) => frame.type === 'cancel' && frame.id === events.calls()[1].id));
  events.socket.close();
});

test('what the container sends, and whether a chat runs, reach the windows of the other server', async () => {
  // As a server delivers events: its own hub, joined to the others by a bus.
  const bus = new InMemoryEventBus();
  const hubs = { one: new BusEventHub(bus), two: new BusEventHub(bus) };
  const heard: [string, string][] = [];
  const window = (server: 'one' | 'two', ownerId: string) =>
    hubs[server].register({ id: `${ownerId}-on-${server}`, ownerId, send: (channel) => heard.push([`${ownerId}-on-${server}`, channel]) > 0 });
  window('two', 'alice');
  window('two', 'bob');
  const { one, two } = await startTwoServers('servers', (serverId) => ({
    sendToWindows: (ownerId, senderId, channel, payload) =>
      runAsOwner(ownerId, () => {
        if (senderId) {
          hubs[serverId].push(senderId, channel as 'library:changed', payload as never);
        } else {
          hubs[serverId].broadcast(channel as 'library:changed', payload as never);
        }
      })
  }));
  const events = await containerOnOne(one);

  events.send({ type: 'event', sequence: 1, senderId: null, channel: 'library:changed', payload: null });
  events.send({ type: 'event', sequence: 2, senderId: 'alice-on-two', channel: 'chat:delta', payload: { threadId: 'chat', seq: 1 } });
  // A container naming another user's window reaches nobody.
  events.send({ type: 'event', sequence: 3, senderId: 'bob-on-two', channel: 'chat:delta', payload: { threadId: 'chat', seq: 2 } });
  await until(() => events.frames.some((frame) => frame.type === 'received' && frame.sequence === 3));
  assert.deepEqual(heard, [
    ['alice-on-two', 'library:changed'],
    ['alice-on-two', 'chat:delta']
  ]);

  events.send({ type: 'status', runningChats: ['chat'], runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  await until(() => isRunning(two, 1));
  events.send({ type: 'status', runningChats: [], runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  await until(() => isRunning(two, 0));
  events.socket.close();
});

test('a container that connects to another server is called there, and is not taken for running once it stopped', async () => {
  const { one, two } = await startTwoServers('servers');
  const events = await containerOnOne(one);
  events.send({ type: 'status', runningChats: ['chat'], runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  await until(() => isRunning(two, 1));
  const cutOff = assert.rejects(ask(one, 'alice', 'files:read', 'chat', 'slow'), /another server/);
  await until(() => events.calls().length === 2);

  events.socket.close();
  const moved = connectEvents(two.url, events.headers);
  await until(() => moved.frames.some((frame) => frame.type === 'welcome'));
  moved.send({ type: 'status', runningChats: [], runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  await until(() => isRunning(one, 0));

  const answered = ask(one, 'alice', 'files:read', 'chat', 'a.txt');
  await until(() => moved.calls().length === 1);
  moved.answer(moved.calls()[0], 'read there');
  assert.equal(await answered, 'read there');
  // What the first server still waited for cannot be answered any more.
  await one.hub.sweep();
  await cutOff;

  two.hub.stop('alice', 'idle');
  moved.socket.close();
  await until(() => isRunning(two, 0));
  assert.deepEqual(await one.hub.runningChats('alice'), []);
});

test('a call made while the holder’s server is gone waits for the container to connect again, and is sent to it once', async () => {
  const { one, two } = await startTwoServers('servers');
  const events = await containerOnOne(one);
  await one.crash();
  const answered = ask(two, 'alice', 'files:read', 'chat', 'a.txt');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(two.started.length, 0, 'its container may still come back');

  const moved = connectEvents(two.url, events.headers);
  await until(() => moved.calls().length === 1);
  moved.answer(moved.calls()[0], 'reconnected');
  assert.equal(await answered, 'reconnected');
  assert.equal(moved.calls().length, 1);
  moved.socket.close();
});

/** Alice's container falls silent for longer than a lease allows, and a server notices. */
async function loseContainer(server: Server) {
  await runUnscoped(() => server.appDb.updateTable('container_leases').set({ last_seen_at: 0 }).where('owner_id', '=', 'alice').execute());
  await server.hub.sweep();
}

test('a call its container never got goes to the next container, once, and one it got is not sent again', async () => {
  const { one, two } = await startTwoServers('servers');
  const events = await containerOnOne(one);
  const sent = assert.rejects(ask(one, 'alice', 'files:read', 'chat', 'sent'), /stopped answering/);
  await until(() => events.calls().length === 2);
  events.socket.close();
  await until(() => !one.hub.isConnected('alice'));

  const unsent = ask(one, 'alice', 'files:read', 'chat', 'unsent');
  const passed = ask(two, 'alice', 'files:read', 'chat', 'passed');
  await new Promise((resolve) => setTimeout(resolve, 100));
  await loseContainer(one);
  await sent;
  await until(() => one.started.length + two.started.length === (one.started.length ? 2 : 1));
  const holder = one.started.length === 2 ? one : two;
  const container = await containerWith(holder.url, holder.started.at(-1)!.joinToken);
  const next = connectEvents(holder.url, container.headers);
  await until(() => next.calls().length === 2);
  assert.deepEqual(
    next
      .calls()
      .map((call) => call.args[1])
      .sort(),
    ['passed', 'unsent']
  );
  next.calls().forEach((call) => next.answer(call, call.args[1]));
  assert.deepEqual([await unsent, await passed], ['unsent', 'passed']);
  next.socket.close();
});

test('a wait for a container ends after the time a container has to start', async () => {
  const { one, two } = await startTwoServers('servers', () => ({ timing: { readyTimeoutMs: 600 } }));
  await containerOnOne(one).then((events) => events.socket.close());
  await one.crash();
  await assert.rejects(ask(two, 'alice', 'files:read', 'chat', 'a.txt'), /could not be reached/);
});

test('a call that was passed on fails when the server it went to is lost, and is not sent again', async () => {
  const { one, two } = await startTwoServers('servers', () => ({ timing: { holderCheckMs: 30 } }));
  const events = await containerOnOne(one);
  const passed = assert.rejects(ask(two, 'alice', 'files:read', 'chat', 'a.txt'), /before it answered/);
  await until(() => events.calls().length === 2);
  // Nothing the first server says is heard any more.
  await one.cluster!.close();
  const moved = connectEvents(two.url, events.headers);
  await until(() => moved.frames.some((frame) => frame.type === 'welcome'));
  await passed;
  assert.equal(moved.calls().length, 0);
  moved.socket.close();
});

test('what only a live container can do is answered at rest when that container is lost, and starts no other', async () => {
  const { one } = await startTwoServers('servers');
  const events = await containerOnOne(one);
  await addChat(one);
  events.socket.close();
  await until(() => !one.hub.isConnected('alice'));
  const stopped = ask(one, 'alice', 'agent:stop', 'chat');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await loseContainer(one);
  await stopped;
  assert.equal(one.started.length, 1);
});

const addChat = (server: Server) =>
  runAsOwner('alice', () =>
    server.appDb.insertInto('threads').values({ id: 'chat', title: 'T', model: 'm', mode: 'work', created_at: 1, updated_at: 1 }).execute()
  );

const phasesOf = (server: Server) =>
  server.sent.flatMap(({ payload }) => {
    const { event } = (payload as { item?: { event?: { type: string; phase?: string } } }).item ?? {};

    return event?.type === 'workspace_status' ? [event.phase] : [];
  });

test('a stop on another server than the one that prepares the message sends nothing, while consecutive messages queue', async () => {
  const { one, two } = await startTwoServers('servers');
  await addChat(one);
  const submitted = ask(one, 'alice', 'chat:submit', 'chat', 'draft', []);
  await until(() => one.started.length === 1);
  assert.equal(await ask(two, 'alice', 'chat:submit', 'chat', 'another', []), 'queued', 'consecutive messages queue while starting');
  await ask(two, 'alice', 'agent:stop', 'chat');

  const container = await containerWith(one.url, one.started[0].joinToken);
  const events = connectEvents(one.url, container.headers);
  await until(() => events.calls().length === 1 || events.frames.some((frame) => frame.type === 'welcome'));
  // The container may be ready before the server has looked: the last look, just before the message is sent, sees the stop.
  events.calls().forEach((call) => events.answer(call, undefined));
  assert.equal(await submitted, 'notSent');
  assert.ok(!events.calls().some((call) => call.channel === 'chat:submit'));
  assert.deepEqual(phasesOf(one), ['session', 'ready']);

  // Nothing of the cancelled preparation stays: the next message is taken.
  const before = events.calls().length;
  const again = ask(two, 'alice', 'chat:submit', 'chat', 'next', []);
  await until(() =>
    events
      .calls()
      .slice(before)
      .some((call) => call.channel === PREPARE_CHAT_CHANNEL)
  );
  events.answer(events.calls().at(-1)!, undefined);
  await until(() => events.calls().some((call) => call.channel === 'chat:submit'));
  events.answer(events.calls().at(-1)!, 'sent');
  assert.equal(await again, 'sent');
  events.socket.close();
});

test('consecutive queue:sendNow while starting promotes items to the front in order without interrupting startup', async () => {
  const { one, two } = await startTwoServers('servers');
  await addChat(one);

  const submitted = ask(one, 'alice', 'chat:submit', 'chat', 'first', []);
  await until(() => one.started.length === 1);
  assert.equal(await ask(two, 'alice', 'chat:submit', 'chat', 'second', []), 'queued');
  assert.equal(await ask(two, 'alice', 'chat:submit', 'chat', 'third', []), 'queued');
  assert.equal(await ask(two, 'alice', 'chat:submit', 'chat', 'fourth', []), 'queued');

  const snapshotBefore = (await ask(one, 'alice', 'chat:snapshot', 'chat')) as { state: { queue?: { items: { id: string; text: string }[] } } };
  const [second, third, fourth] = snapshotBefore.state.queue?.items ?? [];
  assert.deepEqual([second?.text, third?.text, fourth?.text], ['second', 'third', 'fourth']);

  assert.equal(await ask(two, 'alice', 'queue:sendNow', 'chat', third.id), 'sent');
  assert.equal(await ask(two, 'alice', 'queue:sendNow', 'chat', fourth.id), 'sent');
  // Clicking "Send now" on the same item again is a no-op and preserves its promoted position.
  assert.equal(await ask(two, 'alice', 'queue:sendNow', 'chat', third.id), 'sent');

  const snapshotAfter = (await ask(one, 'alice', 'chat:snapshot', 'chat')) as { state: { queue?: { items: { id: string; text: string }[] } } };
  assert.deepEqual(
    snapshotAfter.state.queue?.items.map((item) => item.text),
    ['third', 'fourth', 'second']
  );

  const container = await containerWith(one.url, one.started[0].joinToken);
  const events = connectEvents(one.url, container.headers);
  await until(() => events.calls().length === 1);
  events.answer(events.calls()[0], undefined);
  await until(() => events.calls().length === 2);
  assert.equal(events.calls()[1].channel, 'chat:submit');
  events.answer(events.calls()[1], 'sent');
  assert.equal(await submitted, 'sent');
  events.socket.close();
});

test('a message waits for the next container when its own was lost, the window says so, and a stop still works', async () => {
  const { one } = await startTwoServers('servers');
  const events = await containerOnOne(one);
  await addChat(one);
  events.socket.close();
  await until(() => !one.hub.isConnected('alice'));

  const stopped = ask(one, 'alice', 'chat:submit', 'chat', 'first', []);
  await until(() => phasesOf(one).length === 1);
  const stopping = ask(one, 'alice', 'agent:stop', 'chat');
  assert.equal(await stopped, 'notSent');
  assert.deepEqual(phasesOf(one), ['session', 'ready']);

  const submitted = ask(one, 'alice', 'chat:submit', 'chat', 'second', []);
  await until(() => phasesOf(one).length === 3);
  await loseContainer(one);
  await stopping;
  await until(() => one.started.length === 2);
  const container = await containerWith(one.url, one.started[1].joinToken);
  const next = connectEvents(one.url, container.headers);
  await until(() => next.calls().length === 1);
  next.answer(next.calls()[0], undefined);
  await until(() => next.calls().length === 2);
  next.answer(next.calls()[1], 'sent');
  assert.equal(await submitted, 'sent');
  assert.deepEqual(
    next.calls().map((call) => [call.channel, call.args[1]]),
    [
      [PREPARE_CHAT_CHANNEL, undefined],
      ['chat:submit', 'second']
    ]
  );
  assert.deepEqual(phasesOf(one), ['session', 'ready', 'session', 'ready']);
  next.socket.close();
});

for (const sender of ['one', 'two'] as const) {
  test(`a message sent to server ${sender} whose container dies while it prepares the chat waits for the next one`, async () => {
    const servers = await startTwoServers('servers', () => ({ timing: { holderCheckMs: 200 } }));
    const { one, [sender]: asked } = servers;
    const events = await containerOnOne(one);
    await addChat(one);

    const submitted = ask(asked, 'alice', 'chat:submit', 'chat', 'hello', []);
    await until(() => events.calls().at(-1)?.channel === PREPARE_CHAT_CHANNEL);
    assert.deepEqual(phasesOf(asked), [], 'nothing is said while the container is there');
    events.socket.close();
    await until(() => phasesOf(asked).at(-1) === 'session');

    await loseContainer(one);
    await until(() => one.started.length === 2);
    const container = await containerWith(one.url, one.started[1].joinToken);
    const next = connectEvents(one.url, container.headers);
    await until(() => next.calls().length === 1);
    // Longer than the other server takes to notice that a container is gone from where it was.
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.deepEqual(
      next.calls().map((call) => call.channel),
      [PREPARE_CHAT_CHANNEL]
    );
    next.answer(next.calls()[0], undefined);
    await until(() => next.calls().length === 2);
    assert.equal(next.calls()[1].channel, 'chat:submit');
    next.answer(next.calls()[1], 'sent');
    assert.equal(await submitted, 'sent');
    assert.deepEqual(phasesOf(asked), ['session', 'ready']);
    next.socket.close();
  });
}

test('a change made on one server is told to the container on the other', async () => {
  const { one, two } = await startTwoServers('servers');
  const events = await containerOnOne(one);
  const topics = () => events.frames.flatMap((frame) => (frame.type === 'notice' ? [frame.topic] : []));

  await ask(two, 'alice', 'instructions:setGlobal', 'told across');
  await until(() => topics().includes('setup'));
  await ask(two, 'alice', 'threads:rename', 'chat', 'Renamed');
  await until(() => topics().includes('chat'));
  events.socket.close();
});

const json = (value: unknown) => JSON.stringify(value);

/** A connector that signs people in: it says where, registers whoever asks and trades a code for a token. */
async function startConnector() {
  const codes: string[] = [];
  const service = createServer(async (incoming, response) => {
    const origin = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) {
      chunks.push(chunk as Buffer);
    }

    const reply = (value: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(json(value));
    };

    const path = (incoming.url ?? '').split('?')[0];
    if (path.startsWith('/.well-known/oauth-protected-resource')) {
      reply({ resource: `${origin}/mcp`, authorization_servers: [origin] });
    } else if (path.startsWith('/.well-known/oauth-authorization-server')) {
      reply({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256']
      });
    } else if (path === '/register') {
      reply({ ...(JSON.parse(Buffer.concat(chunks).toString()) as object), client_id: 'client' }, 201);
    } else if (path === '/token') {
      codes.push(new URLSearchParams(Buffer.concat(chunks).toString()).get('code') ?? '');
      reply({ access_token: 'connector-token', token_type: 'bearer', refresh_token: 'connector-refresh' });
    } else {
      response.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` }).end();
    }
  });
  await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${(service.address() as AddressInfo).port}/mcp`, codes, close: () => service.close() };
}

test('a connector sign-in that comes back to another server is finished by the one that began it', async () => {
  const connector = await startConnector();
  const oauthCallback = () => ({ url: 'https://pengy.example/oauth/connectors/callback', hub: new OAuthCallbackHub() });
  const { one, two } = await startTwoServers('servers', () => ({ oauthCallback: oauthCallback(), fetch }));

  await ask(one, 'alice', 'mcp:add', 'docs', { target: connector.url, secrets: [], auth: { type: 'oauth' } });
  const signedIn = ask<{ name: string; status: string }[]>(one, 'alice', 'mcp:signin', 'docs');
  const opened = () => one.sent.find((event) => event.channel === 'app:openExternal');
  await until(() => !!opened());
  const page = new URL(String(opened()!.payload));
  // The browser comes back to the other server.
  const returned = new URL('https://pengy.example/oauth/connectors/callback');
  returned.searchParams.set('state', page.searchParams.get('state')!);
  returned.searchParams.set('code', 'the-code');
  // The other server hears which one began it a moment after the page opened; a person takes longer than that.
  await new Promise((resolve) => setTimeout(resolve, 200));
  const shown = await two.finishSignIn(returned);

  assert.equal(shown.status, 200);
  await signedIn;
  assert.deepEqual(connector.codes, ['the-code']);
  const rows = await one.documents.rows('alice');
  assert.ok(rows.has('mcp-oauth.json/docs'));
  const stored = await runAsOwner('alice', () => one.appDb.selectFrom('user_documents').select('content').execute());
  assert.ok(!stored.some((row) => row.content.includes('connector-token')), 'a token is kept unsealed');
  connector.close();
});
