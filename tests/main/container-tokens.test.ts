// The encrypted tokens a container carries for a lent key (docs/container-contract.md, "Tokens for lent keys"): any server of the
// control plane takes them, and only from the container and for the chat they were given for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AccessTokens } from '@mempengy/core/container/control/access-tokens';
import { CHAT_HEADER, CONTAINER_PATHS, gatewayUrl, LENT_KEY_HEADER } from '@mempengy/core/container/protocol';
import { runAsOwner } from '@mempengy/core/ownership';
import type { ModelLend } from '@mempengy/shared/model-lend';
import { containerWith, startBehindOneAddress } from '../support/control-plane';
import { connectEvents, until } from '../support/event-socket';
import { fieldOf } from '../support/field';

const LENT: ModelLend = { providerId: 'openai', key: 'sk-lent-for-this-turn-123456', kind: 'apiKey', model: 'desktop-openai:gpt-5' };

type Service = Awaited<ReturnType<typeof startBehindOneAddress>>;
type Copy = Awaited<ReturnType<Service['join']>>;
type Container = Awaited<ReturnType<typeof containerWith>>;

/** What a container was given to carry. */
interface Carried {
  lentKey?: string;
}

async function addChat({ appDb }: Service, ownerId: string, id: string, parentId: string | null = null) {
  const chat = { id, title: 'Chat', model: 'm', mode: 'work', parent_thread_id: parentId, created_at: 1, updated_at: 1 } as const;
  await runAsOwner(ownerId, () => appDb.insertInto('threads').values(chat).execute());
}

/** Two copies behind one address, and Alice with two chats. */
async function setUp() {
  const service = await startBehindOneAddress('tokens', {
    // The provider's real name resolves to nothing here, so a request that is let through says it could not be looked up.
    addresses: { allowedInternalHosts: ['127.0.0.1'], resolve: async () => [] }
  });
  const [one, two] = [await service.join('one'), await service.join('two')];
  await addChat(service, 'alice', 'chat');
  await addChat(service, 'alice', 'other');

  return { service, one, two };
}

/** Whether the lent key serves a request, asked twice so that both copies are. */
function askWith(service: Service, container: Container, { lentKey }: Carried, chatId: string | null = 'chat') {
  const chat: Record<string, string> = chatId ? { [CHAT_HEADER]: chatId } : {};
  const twice = async (ask: () => Promise<boolean>) => {
    const answers = [await ask(), await ask()];
    assert.equal(answers[0], answers[1], 'the copies do not agree');

    return answers[0];
  };

  return {
    lent: () =>
      twice(async () => {
        const headers: Record<string, string> = { ...container.headers, ...chat, ...(lentKey ? { [LENT_KEY_HEADER]: lentKey } : {}) };
        const target = gatewayUrl(service.url, 'provider', 'desktop-openai', 'https://api.openai.com/v1/responses');
        const answer = await fetch(target, { method: 'POST', headers, body: '{"model":"gpt-5"}' });
        const text = await answer.text();
        assert.match(text, /could not be looked up|your own model key/);
        assert.ok(!text.includes(LENT.key));

        return text.includes('could not be looked up');
      })
  };
}

/** Connects a container and keeps what its calls bring, as the runtime does. */
function connect(service: Service, container: Container, carried: Carried) {
  const events = connectEvents(service.url, container.headers);
  const status = (runningChats: string[]) => events.send({ type: 'status', runningChats, runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  const takeCall = async () => {
    await until(() => events.calls().length > 0);
    const [call] = events.calls();
    events.frames.length = 0;
    carried.lentKey = call.lentModel?.token ?? carried.lentKey;
    events.answer(call, undefined);

    return call;
  };

  return { ...events, status, takeCall };
}

const send = (copy: Copy) => copy.answer({ ownerId: 'alice', senderId: 'window', channel: 'agent:send', args: ['chat', 'hello', []], lend: LENT });

async function isRunning(copy: Copy, chatId: string): Promise<boolean> {
  const chats = await copy.hub.runningChats('alice');

  return chats.includes(chatId);
}

/** Alice's turn: her message reached copy `from` and brought a key. */
async function startTurn({ service, one, from = one }: { service: Service; one: Copy; from?: Copy }) {
  const answered = send(from);
  await until(() => from.started.length === 1);
  const container = await containerWith(service.url, from.started[0].joinToken);
  const carried: Carried = {};
  const events = connect(service, container, carried);
  const call = await events.takeCall();
  await answered;
  events.status(['chat']);
  await until(() => isRunning(one, 'chat'));

  return { container, carried, events, call };
}

test('a lent key serves whichever server a request reaches', async () => {
  const { service, one } = await setUp();
  const { container, carried, call } = await startTurn({ service, one });
  assert.ok(!JSON.stringify(call).includes(LENT.key));
  assert.equal(await askWith(service, container, carried).lent(), true);
  assert.equal(await askWith(service, container, carried, null).lent(), true, 'a request that names no chat');
  assert.equal(await askWith(service, container, {}).lent(), false, 'without the token');
});

test('a message sent to another server than the container’s brings the key there, encrypted', async () => {
  const { service, one, two } = await setUp();
  const { events } = await startTurn({ service, one });
  const passed: string[] = [];
  const call = two.cluster!.call.bind(two.cluster);
  two.cluster!.call = (...args) => {
    passed.push(JSON.stringify(args));

    return call(...args);
  };

  const answered = send(two);
  const { lentModel } = await events.takeCall();
  await answered;
  assert.ok(lentModel?.token);
  assert.ok(passed.length > 0 && !passed.join().includes(LENT.key), 'the key itself crossed between servers');
});

test('the turn goes on when the server that held the container ends, and with a new one in its place', async () => {
  const { service, one, two } = await setUp();
  const { container, carried } = await startTurn({ service, one });
  await one.crash();
  service.route.urls = [two.url];
  service.route.events = two.url;
  assert.equal(await askWith(service, container, carried).lent(), true, 'before the container is connected again');

  const events = connect(service, container, carried);
  await until(() => events.frames.some((frame) => frame.type === 'welcome'));
  events.status(['chat']);
  await service.join('three');
  assert.equal(await askWith(service, container, carried).lent(), true);
});

test('a token serves no other user, container or chat', async () => {
  const { service, one } = await setUp();
  const { container, carried, events } = await startTurn({ service, one });
  await addChat(service, 'bob', 'bobs');
  const start = await one.leases.start('bob', { serverId: 'one', serverUrl: service.url });
  assert.ok(start.isStarted);
  const bob = await containerWith(service.url, start.joinToken);
  assert.ok(await one.leases.setRunningChats(bob, ['bobs', 'chat']));
  for (const chatId of ['bobs', 'chat', null]) {
    assert.equal(await askWith(service, bob, carried, chatId).lent(), false, `for Bob, in ${chatId}`);
  }

  events.status(['chat', 'other']);
  await until(() => isRunning(one, 'other'));
  for (const chatId of ['other', 'bobs', 'none-such']) {
    assert.equal(await askWith(service, container, carried, chatId).lent(), false, `in ${chatId}`);
  }
});

test('a token of a container that was replaced is refused, and the new one gets the key with the next message', async () => {
  const { service, one } = await setUp();
  const { container, carried, events } = await startTurn({ service, one });
  one.hub.stop('alice', 'upgrade');
  await until(() => events.frames.some((frame) => frame.type === 'stop'));
  events.socket.close();
  await until(async () => !(await one.leases.current('alice')));
  const old = await fetch(`${service.url}${CONTAINER_PATHS.git}/git.example/repo.git/info/refs?service=git-upload-pack`, { headers: container.headers });
  assert.equal(old.status, 409, 'the old container itself');

  const answered = send(one);
  await until(() => one.started.length === 2);
  const next = await containerWith(service.url, one.started[1].joinToken);
  const nextCarried: Carried = {};
  const nextEvents = connect(service, next, nextCarried);
  await nextEvents.takeCall();
  await answered;
  nextEvents.status(['chat']);
  await until(() => isRunning(one, 'chat'));
  assert.equal(await askWith(service, next, carried).lent(), false);
  assert.equal(await askWith(service, next, nextCarried).lent(), true);
});

test('a token serves while its chat, or one it started, runs, and not after', async () => {
  const { service, one } = await setUp();
  const { container, carried, events } = await startTurn({ service, one });
  await addChat(service, 'alice', 'worker', 'chat');
  events.status(['chat', 'worker']);
  await until(() => isRunning(one, 'worker'));
  assert.equal(await askWith(service, container, carried, 'worker').lent(), true);

  events.status(['worker', 'other']);
  await until(async () => !(await isRunning(one, 'chat')));
  assert.equal(await askWith(service, container, carried, 'worker').lent(), true, 'the worker outlives the chat’s turn');

  events.status(['other']);
  await until(async () => !(await isRunning(one, 'worker')));
  for (const chatId of ['chat', 'worker', null]) {
    assert.equal(await askWith(service, container, carried, chatId).lent(), false, `in ${chatId}`);
  }
});

test('a request that overtakes the word that its chat runs waits for it', async () => {
  const { service, one } = await setUp();
  const { container, carried, events } = await startTurn({ service, one });
  events.status([]);
  await until(async () => !(await isRunning(one, 'chat')));
  setTimeout(() => events.status(['chat']), 60);
  assert.equal(await askWith(service, container, carried).lent(), true);
});

test('a token made for one use, by another secret, or changed on the way opens nothing', async () => {
  const [tokens, others] = [new AccessTokens('one secret'), new AccessTokens('another secret')];
  const binding = { ownerId: 'alice', containerId: 'container', epoch: 1, chatId: 'chat' };
  const lent = await tokens.sealLentKey(binding, LENT);
  assert.equal(await fieldOf(tokens.openLentKey(lent), 'key'), LENT.key);
  assert.ok(!Buffer.from(lent, 'base64url').toString('latin1').includes(LENT.key));
  assert.equal(await others.openLentKey(lent), undefined);
  assert.equal(await tokens.openLend(lent), undefined);
  const passed = await tokens.sealLend({ ownerId: 'alice', chatId: 'chat', lend: LENT });
  assert.equal(await tokens.openLentKey(passed), undefined);
});
