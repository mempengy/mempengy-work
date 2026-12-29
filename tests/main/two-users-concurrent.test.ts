/** Two users at work in the same moment. Where it matters, a request to the provider is held open while the other user calls. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE_MARK, mentionsAlice, pick, TwoUsers, waitUntil, type User } from '../support/two-users';

const EVERYONE: User[] = ['alice', 'bob', 'local'];

const markOf = (user: User) => (user === 'alice' ? ALICE_MARK : `${user}mark`);

describe('two users at once', () => {
  let server: TwoUsers;
  const providers = new Map<User, Awaited<ReturnType<TwoUsers['useOwnProvider']>>>();

  before(async () => {
    server = await TwoUsers.start();
    for (const user of EVERYONE) {
      providers.set(user, await server.useOwnProvider(user));
    }
  });

  after(async () => {
    server?.outside.releaseAll();
    await server?.close();
  });

  it('keeps each user’s settings when all change them together', async () => {
    const change = async (user: User) => {
      const mark = markOf(user);
      await Promise.all([
        server.call(user, 'profile:set', { userName: `${mark}-name` }),
        server.call(user, 'instructions:setGlobal', `${mark}-instructions`),
        server.call(user, 'settings:connectOllama', `http://${mark}-ollama.test:11434`),
        server.call(user, 'settings:setKey', 'anthropic', `${mark}-anthropic-key`),
        server.call(user, 'mcp:add', `${mark}-connector`, { target: `https://${mark}.connector.test/mcp`, secrets: [] })
      ]);
    };

    await Promise.all(EVERYONE.map(change));

    const read = async (user: User) =>
      JSON.stringify(await Promise.all(['settings:get', 'mcp:list'].map((channel) => server.call(user, channel)))).toLowerCase();
    const readings = await Promise.all(EVERYONE.map(read));
    for (const [index, user] of EVERYONE.entries()) {
      for (const written of ['-name', '-instructions', '-ollama', '-connector']) {
        assert.ok(readings[index].includes(`${markOf(user)}${written}`), `${user} reads back ${written}`);
      }

      for (const other of EVERYONE.filter((candidate) => candidate !== user)) {
        assert.ok(!readings[index].includes(markOf(other)), `${user} reads ${other}’s settings`);
      }
    }
  });

  it('runs two chats at once, each with its own model and key', async () => {
    const threads = new Map<User, string>();
    for (const user of ['alice', 'bob'] as const) {
      threads.set(user, await server.createThread(user, 'at once'));
    }

    const hold = server.outside.hold((request) => request.url.endsWith('/chat/completions'));
    const firstSent = server.outside.sent.length;
    const chats = Promise.all((['alice', 'bob'] as const).map((user) => server.chat(user, threads.get(user)!, `${markOf(user)}-question`)));
    await waitUntil(() => hold.held.length === 2, 'both models are asked');
    hold.release();
    const [hers, his] = await chats;

    for (const request of server.outside.sent.slice(firstSent).filter((sent) => sent.url.endsWith('/chat/completions'))) {
      const user = request.body.includes(`${ALICE_MARK}-question`) ? 'alice' : 'bob';
      const { key } = providers.get(user)!;
      assert.equal(request.url, `https://${user === 'alice' ? `${ALICE_MARK}-provider` : 'bob-provider'}.models.test/v1/chat/completions`);
      assert.equal(request.authorization, `Bearer ${key}`, `the key of ${user}’s chat`);
    }

    assert.ok(mentionsAlice(hers), 'Alice has her answer');
    assert.ok(!mentionsAlice(his), 'Bob has Alice’s words in his chat');
  });

  it('lets another user’s delete neither stop nor empty a run that is under way', async () => {
    const threadId = await server.createThread('alice', 'still running');
    const hold = server.outside.hold((request) => request.url.endsWith('/chat/completions'));
    server.trackChat('alice', threadId);
    assert.equal(await server.call('alice', 'chat:submit', threadId, `${ALICE_MARK}-running-question`, []), 'sent');
    await waitUntil(() => hold.held.length === 1, 'the model is asked');
    await server.attempt('bob', 'threads:delete', threadId);
    hold.release();

    let blocks = '';
    const hasAnswer = async () => {
      blocks = JSON.stringify(await server.attempt('alice', 'chat:snapshot', threadId));

      return blocks.includes(`${ALICE_MARK}-answer`);
    };

    await waitUntil(hasAnswer, 'her answer is in her chat', 4_000).catch(() => undefined);

    assert.match(blocks, /alicemark-running-question/, 'her message is gone');
    assert.match(blocks, /alicemark-answer/, 'her answer never came');
  });

  it('renews two users’ tokens of one provider at once, each with their own', async () => {
    // One sign-in after the other: two at once are a test of their own, in `two-users-leaks.test.ts`.
    for (const user of ['alice', 'bob'] as const) {
      server.outside.signingIn = user;
      await server.call(user, 'providers:startDeviceAuth', 'opencode-go');
      await waitUntil(
        async () => pick(server.call<{ keys: Record<string, boolean> }>(user, 'settings:get'), 'keys').then((keys) => keys['opencode-go'] === true),
        `${user} is signed in`
      );
    }

    const hold = server.outside.hold((request) => request.body.includes('refresh_token'));
    const firstSent = server.outside.sent.length;
    const hers = server.call('alice', 'providers:usage', 'opencode-go', true);
    await waitUntil(() => hold.held.length === 1, 'Alice’s token is being renewed');
    const his = server.call('bob', 'providers:usage', 'opencode-go', true);
    // Bob's renewal is his own request. When it never comes, the token his usage is asked with says why.
    await waitUntil(() => hold.held.length === 2, 'Bob’s token is being renewed', 1_000).catch(() => undefined);
    hold.release();
    await Promise.all([hers, his]);

    const asked = server.outside.sent
      .slice(firstSent)
      .filter((request) => request.url.endsWith('/usage'))
      .map((request) => request.authorization.replace(/-\d+$/, ''))
      .sort();
    assert.deepEqual(asked, [`Bearer access-${ALICE_MARK}-alice`, 'Bearer access-bob']);
  });
});
