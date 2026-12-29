// The tokens a container carries for a lent key and for an approved git credential (docs/container-contract.md, "Tokens for lent keys and
// git approvals"): any server of the control plane takes them, and only from the container and for the chat they were given for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AccessTokens } from '@mempengy/core/container/control/access-tokens';
import { CHAT_HEADER, CONTAINER_PATHS, gatewayUrl, GIT_APPROVAL_HEADER, LENT_KEY_HEADER } from '@mempengy/core/container/protocol';
import { runAsOwner } from '@mempengy/core/ownership';
import type { ModelLend } from '@mempengy/shared/model-lend';
import { containerWith, listen, startBehindOneAddress } from '../support/control-plane';
import { connectEvents, until } from '../support/event-socket';
import { fieldOf } from '../support/field';

const LENT: ModelLend = { providerId: 'openai', key: 'sk-lent-for-this-turn-123456', kind: 'apiKey', model: 'desktop-openai:gpt-5' };
const SECRET = 'ghp_0123456789abcdefghijklmnop';

type Service = Awaited<ReturnType<typeof startBehindOneAddress>>;
type Copy = Awaited<ReturnType<Service['join']>>;
type Container = Awaited<ReturnType<typeof containerWith>>;

/** What a container was given to carry. */
interface Carried {
  lentKey?: string;
  approvals: string[];
}

async function addChat({ appDb }: Service, ownerId: string, id: string, parentId: string | null = null) {
  const chat = { id, title: 'Chat', model: 'm', mode: 'work', parent_thread_id: parentId, created_at: 1, updated_at: 1 } as const;
  await runAsOwner(ownerId, () => appDb.insertInto('threads').values(chat).execute());
}

/** Two copies behind one address, a git host, and Alice with a credential and two chats. */
async function setUp() {
  const gitHost = await listen((incoming, response) => void response.end(incoming.headers.authorization ? 'signed in' : 'stranger'));
  const service = await startBehindOneAddress('tokens', {
    // The provider's real name resolves to nothing here, so a request that is let through says it could not be looked up.
    addresses: { allowedInternalHosts: ['127.0.0.1'], resolve: async () => [] },
    gitUpstreamOf: () => new URL(gitHost.url)
  });
  const [one, two] = [await service.join('one'), await service.join('two')];
  const credential = await service.gitCredentials.add('alice', { label: 'Work', kind: 'github', host: 'git.example', secret: SECRET });
  await addChat(service, 'alice', 'chat');
  await addChat(service, 'alice', 'other');

  return { service, one, two, credential };
}

/** Whether the lent key and the git credential serve a request, asked twice so that both copies are. */
function askWith(service: Service, container: Container, { lentKey, approvals }: Carried, chatId: string | null = 'chat') {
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
      }),
    git: () =>
      twice(async () => {
        const headers: Record<string, string> = { ...container.headers, ...chat, ...(approvals.length ? { [GIT_APPROVAL_HEADER]: approvals.join(',') } : {}) };
        const answer = await fetch(`${service.url}${CONTAINER_PATHS.git}/git.example/repo.git/info/refs?service=git-upload-pack`, { headers });
        const text = await answer.text();

        return answer.status === 200 && text === 'signed in';
      })
  };
}

type Asking = ReturnType<typeof askWith>;

const served = async (asking: Asking) => [await asking.lent(), await asking.git()];

/** Connects a container and keeps what its calls bring, as the runtime does. */
function connect(service: Service, container: Container, carried: Carried) {
  const events = connectEvents(service.url, container.headers);
  const status = (runningChats: string[]) => events.send({ type: 'status', runningChats, runningJobs: 0, waitingTimers: 0, unsavedProjects: [] });
  let sequence = 0;
  const askForGit = (chatId = 'chat') =>
    events.send({
      type: 'event',
      sequence: ++sequence,
      senderId: null,
      channel: 'chat:delta',
      payload: {
        threadId: chatId,
        seq: sequence,
        at: 0,
        item: {
          kind: 'event',
          event: { type: 'interrupt', requests: [{ call: { id: 'c', name: 'credential_access', args: { host: 'git.example' } }, allowed: ['approve'] }] }
        }
      }
    });
  const takeCall = async () => {
    await until(() => events.calls().length > 0);
    const [call] = events.calls();
    events.frames.length = 0;
    carried.lentKey = call.lentModel?.token ?? carried.lentKey;
    carried.approvals.push(...(call.gitApprovals ?? []).map(({ token }) => token));
    events.answer(call, undefined);

    return call;
  };

  return { ...events, status, askForGit, takeCall };
}

const send = (copy: Copy) => copy.answer({ ownerId: 'alice', senderId: 'window', channel: 'agent:send', args: ['chat', 'hello', []], lend: LENT });
const approve = (copy: Copy) => copy.answer({ ownerId: 'alice', senderId: 'window', channel: 'agent:resume', args: ['chat', [{ type: 'approve' }]] });
const seenBy = (copy: Copy) => until(() => copy.sent.some((event) => event.channel === 'chat:delta'));

async function isRunning(copy: Copy, chatId: string): Promise<boolean> {
  const chats = await copy.hub.runningChats('alice');

  return chats.includes(chatId);
}

/** Alice's turn: her message reached copy `from` and brought a key, and she said yes to the git credential. */
async function startTurn({ service, one, from = one }: { service: Service; one: Copy; from?: Copy }) {
  const answered = send(from);
  await until(() => from.started.length === 1);
  const container = await containerWith(service.url, from.started[0].joinToken);
  const carried: Carried = { approvals: [] };
  const events = connect(service, container, carried);
  const call = await events.takeCall();
  await answered;
  events.status(['chat']);
  events.askForGit();
  await seenBy(one);
  const resumed = approve(from);
  await events.takeCall();
  await resumed;

  return { container, carried, events, call };
}

test('a lent key and a git approval serve whichever server a request reaches', async () => {
  const { service, one } = await setUp();
  const { container, carried, call } = await startTurn({ service, one });
  assert.ok(!JSON.stringify(call).includes(LENT.key));
  assert.deepEqual(await served(askWith(service, container, carried)), [true, true]);
  assert.deepEqual(await served(askWith(service, container, carried, null)), [true, true], 'a request that names no chat');
  assert.deepEqual(await served(askWith(service, container, { approvals: [] })), [false, false], 'without the tokens');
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
  assert.ok(passed.length > 1 && !passed.join().includes(LENT.key), 'the key itself crossed between servers');
});

test('the turn goes on when the server that held the container ends, and with a new one in its place', async () => {
  const { service, one, two } = await setUp();
  const { container, carried } = await startTurn({ service, one });
  await one.crash();
  service.route.urls = [two.url];
  service.route.events = two.url;
  assert.deepEqual(await served(askWith(service, container, carried)), [true, true], 'before the container is connected again');

  const events = connect(service, container, carried);
  await until(() => events.frames.some((frame) => frame.type === 'welcome'));
  events.status(['chat']);
  await service.join('three');
  assert.deepEqual(await served(askWith(service, container, carried)), [true, true]);
});

test('a token serves no other user, container or chat', async () => {
  const { service, one } = await setUp();
  const { container, carried, events } = await startTurn({ service, one });
  await addChat(service, 'bob', 'bobs');
  await service.gitCredentials.add('bob', { label: 'Bob', kind: 'github', host: 'git.example', secret: SECRET });
  const start = await one.leases.start('bob', { serverId: 'one', serverUrl: service.url });
  assert.ok(start.isStarted);
  const bob = await containerWith(service.url, start.joinToken);
  assert.ok(await one.leases.setRunningChats(bob, ['bobs', 'chat']));
  for (const chatId of ['bobs', 'chat', null]) {
    assert.deepEqual(await served(askWith(service, bob, carried, chatId)), [false, false], `for Bob, in ${chatId}`);
  }

  events.status(['chat', 'other']);
  await until(() => isRunning(one, 'other'));
  for (const chatId of ['other', 'bobs', 'none-such']) {
    assert.deepEqual(await served(askWith(service, container, carried, chatId)), [false, false], `in ${chatId}`);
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
  const nextCarried: Carried = { approvals: [] };
  const nextEvents = connect(service, next, nextCarried);
  await nextEvents.takeCall();
  await answered;
  nextEvents.status(['chat']);
  await until(() => isRunning(one, 'chat'));
  assert.deepEqual(await served(askWith(service, next, carried)), [false, false]);
  assert.deepEqual(await served(askWith(service, next, nextCarried)), [true, false], 'git is asked about again');
});

test('a token serves while its chat, or one it started, runs, and not after', async () => {
  const { service, one } = await setUp();
  const { container, carried, events } = await startTurn({ service, one });
  await addChat(service, 'alice', 'worker', 'chat');
  events.status(['chat', 'worker']);
  await until(() => isRunning(one, 'worker'));
  assert.deepEqual(await served(askWith(service, container, carried, 'worker')), [true, true]);

  events.status(['worker', 'other']);
  await until(async () => !(await isRunning(one, 'chat')));
  assert.deepEqual(await served(askWith(service, container, carried, 'worker')), [true, true], 'the worker outlives the chat’s turn');

  events.status(['other']);
  await until(async () => !(await isRunning(one, 'worker')));
  for (const chatId of ['chat', 'worker', null]) {
    assert.deepEqual(await served(askWith(service, container, carried, chatId)), [false, false], `in ${chatId}`);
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

test('deleting the credential ends an approval at once', async () => {
  const { service, one, credential } = await setUp();
  const { container, carried } = await startTurn({ service, one });
  await one.answer({ ownerId: 'alice', senderId: 'window', channel: 'gitCredentials:remove', args: [credential.id] });
  assert.equal(await askWith(service, container, carried).git(), false);
});

test('after a long wait for the person, the chat goes on with its key and the approval', async () => {
  const { service, one } = await setUp();
  const { container, carried, events } = await startTurn({ service, one });
  const before = carried.approvals.splice(0).length;
  assert.equal(before, 1);
  // The container counts a chat that waits for an answer among the running ones, for as long as that takes.
  events.askForGit();
  await until(() => events.frames.some((frame) => frame.type === 'received' && frame.sequence === 2));
  const token = await one.tokens.signGitApproval({ ...container, chatId: 'chat' }, 'any');
  const { iat, exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { iat?: number; exp?: number };
  assert.deepEqual([iat, exp], [undefined, undefined], 'a token has no time limit');
  const resumed = approve(one);
  await events.takeCall();
  await resumed;
  assert.deepEqual(await served(askWith(service, container, carried)), [true, true]);
});

test('when the server that saw the question restarts, the yes approves nothing, and the agent’s next question works', async () => {
  const { service, one, two } = await setUp();
  const { container, carried, events: before } = await startTurn({ service, one });
  carried.approvals.length = 0;
  before.askForGit();
  await until(() => before.frames.some((frame) => frame.type === 'received' && frame.sequence === 2));
  await one.crash();
  service.route.urls = [two.url];
  service.route.events = two.url;
  const events = connect(service, container, carried);
  await until(() => events.frames.some((frame) => frame.type === 'welcome'));
  events.status(['chat']);

  const answered = approve(two);
  await events.takeCall();
  await answered;
  assert.deepEqual(await served(askWith(service, container, carried)), [true, false]);

  events.askForGit();
  await seenBy(two);
  const again = approve(two);
  await events.takeCall();
  await again;
  assert.deepEqual(await served(askWith(service, container, carried)), [true, true]);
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

  const approval = await tokens.signGitApproval(binding, 'credential');
  assert.equal(await fieldOf(tokens.readGitApproval(approval), 'credentialId'), 'credential');
  assert.equal(await others.readGitApproval(approval), undefined);
  const [header, , signature] = approval.split('.');
  const changed = Buffer.from(JSON.stringify({ ...binding, chatId: 'other', credentialId: 'credential', aud: 'git-approval' })).toString('base64url');
  assert.equal(await tokens.readGitApproval(`${header}.${changed}.${signature}`), undefined);
  const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${changed}.`;
  assert.equal(await tokens.readGitApproval(unsigned), undefined);
});
