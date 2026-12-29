// Two control-plane servers on one database (docs/container-contract.md): a window may be connected to one and the user's container to
// the other, and nothing the user does notices.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { BusEventHub, InMemoryEventBus } from '../../apps/server/src/state/event-bus';
import { OAuthCallbackHub } from '@mempengy/core/agent/mcp-auth';
import { runAsOwner } from '@mempengy/core/ownership';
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
  await until(() => two.hub.runningChats('alice').length === 1);
  events.send({ type: 'status', runningChats: [], runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  await until(() => two.hub.runningChats('alice').length === 0);
  events.socket.close();
});

test('a container that connects to another server is called there, and is not taken for running once it stopped', async () => {
  const { one, two } = await startTwoServers('servers');
  const events = await containerOnOne(one);
  events.send({ type: 'status', runningChats: ['chat'], runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  await until(() => two.hub.runningChats('alice').length === 1);
  const cutOff = assert.rejects(ask(one, 'alice', 'files:read', 'chat', 'slow'), /another server/);
  await until(() => events.calls().length === 2);

  events.socket.close();
  const moved = connectEvents(two.url, events.headers);
  await until(() => moved.frames.some((frame) => frame.type === 'welcome'));
  moved.send({ type: 'status', runningChats: [], runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  await until(() => one.hub.runningChats('alice').length === 0);

  const answered = ask(one, 'alice', 'files:read', 'chat', 'a.txt');
  await until(() => moved.calls().length === 1);
  moved.answer(moved.calls()[0], 'read there');
  assert.equal(await answered, 'read there');
  // What the first server still waited for cannot be answered any more.
  await one.hub.sweep();
  await cutOff;

  two.hub.stop('alice', 'idle');
  moved.socket.close();
  await until(() => two.hub.runningChats('alice').length === 0);
  assert.deepEqual(one.hub.runningChats('alice'), []);
});

test('a call fails quickly when the server that held the container is gone, then succeeds once the container reconnects', async () => {
  const { one, two } = await startTwoServers('servers');
  const events = await containerOnOne(one);
  await one.cluster?.close();

  await assert.rejects(ask(two, 'alice', 'files:read', 'chat', 'a.txt'), /reconnecting/);

  events.socket.close();
  const moved = connectEvents(two.url, events.headers);
  await until(() => moved.frames.some((frame) => frame.type === 'welcome'));

  const answered = ask(two, 'alice', 'files:read', 'chat', 'a.txt');
  await until(() => moved.calls().length === 1);
  moved.answer(moved.calls()[0], 'reconnected');
  assert.equal(await answered, 'reconnected');
  moved.socket.close();
});

test('a change made on one server is told to the container on the other', async () => {
  const { one, two } = await startTwoServers('servers');
  const events = await containerOnOne(one);
  const topics = () => events.frames.flatMap((frame) => (frame.type === 'notice' ? [frame.topic] : []));

  await ask(two, 'alice', 'instructions:setGlobal', 'told across');
  await until(() => topics().includes('settings'));
  await ask(two, 'alice', 'workspaces:create', 'Elsewhere');
  await until(() => topics().includes('projects'));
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
