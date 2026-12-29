/** What the model is sent for one user's chat, checked on the request itself. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE_MARK, mentionsAlice, REMEMBER, TwoUsers, type User } from '../support/two-users';

describe('what the model is told in another user’s chat', () => {
  let server: TwoUsers;

  /** Every request made with this user's key since `first`. */
  const askedWith = (user: User, first = 0) =>
    server.outside.sent
      .slice(first)
      .filter((request) => request.authorization === `Bearer ${user === 'alice' ? `${ALICE_MARK}-key-of-alice` : `key-of-${user}`}`);

  before(async () => {
    server = await TwoUsers.start();
    for (const user of ['alice', 'bob', 'local'] as const) {
      await server.useOwnProvider(user);
    }

    await server.call('alice', 'profile:set', { userName: `${ALICE_MARK}-name`, personaName: `${ALICE_MARK}-persona` });
    await server.call('alice', 'instructions:setGlobal', `${ALICE_MARK}-instructions`);
    await server.call('alice', 'contrib:huddle:saveHat', {
      name: `${ALICE_MARK}-expert`,
      color: 3,
      short: `${ALICE_MARK}-expert-short`,
      prompt: `${ALICE_MARK}-expert-prompt`
    });
    await server.call('alice', 'mcp:add', `${ALICE_MARK}-connector`, { target: `https://${ALICE_MARK}.connector.test/mcp`, secrets: [] });
    const threadId = await server.createThread('alice', 'notes');
    await server.chat('alice', threadId, `${REMEMBER}${ALICE_MARK}-memory-note`);
  });

  after(async () => {
    await server?.close();
  });

  it('tells the model of Alice’s chat what she has written', async () => {
    const first = server.outside.sent.length;
    await server.chat('alice', await server.createThread('alice', 'next'), 'What do you know about me?');
    const told = askedWith('alice', first)
      .map((request) => request.body)
      .join('\n');
    assert.match(told, /alicemark-memory-note/);
    assert.match(told, /alicemark-instructions/);
  });

  for (const user of ['bob', 'local'] as const) {
    for (const mode of ['an ordinary chat', 'a huddle chat']) {
      it(`says nothing of Alice in ${mode} of ${user === 'bob' ? 'Bob’s' : 'the local user’s'}`, async () => {
        const threadId = await server.createThread(user, mode);
        if (mode === 'a huddle chat') {
          await server.call(user, 'threads:setMode', threadId, 'huddle', true);
        }

        const first = server.outside.sent.length;
        await server.chat(user, threadId, 'What do you know about me?');
        const requests = askedWith(user, first);
        assert.ok(requests.length > 0, 'the model is asked');
        for (const request of requests) {
          const found = request.body.toLowerCase().indexOf(ALICE_MARK);
          assert.ok(!mentionsAlice(request.body), `the model is told: ${request.body.slice(Math.max(0, found - 200), found + 100)}`);
        }
      });
    }
  }
});
