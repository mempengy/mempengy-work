/** What reaches each user's window while one of them works. Bob and the local user do nothing, so anything of theirs is Alice's. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE_MARK, mentionsAlice, pick, seedAlice, TwoUsers, waitUntil } from '../support/two-users';

const OTHERS = ['bob', 'local'] as const;

/** Events that only ever follow from something their receiver did or has. */
const PERSONAL = ['jobs:event', 'providers:authState', 'providers:usage', 'contrib:event'];

describe('the events of one user’s work', () => {
  let server: TwoUsers;

  before(async () => {
    server = await TwoUsers.start();
    server.forgetEvents();
    // Everything she writes, with chats, a huddle and a background job on a computer of hers.
    await seedAlice(server);
    // A sign-in at a provider, and a chat on a provider that reports its limits.
    server.outside.signingIn = 'alice';
    await server.call('alice', 'providers:startDeviceAuth', 'opencode-go');
    await waitUntil(
      async () => pick(server.call<{ keys: Record<string, boolean> }>('alice', 'settings:get'), 'keys').then((keys) => keys['opencode-go'] === true),
      'Alice is signed in'
    );
    await server.call('alice', 'settings:update', { activeModel: 'openai:gpt-5' });
    await server.chat('alice', await server.createThread('alice', `${ALICE_MARK}-limits`), `${ALICE_MARK}-question`);
  });

  after(async () => {
    await server?.close();
  });

  it('sends Alice the events of her own work', () => {
    const channels = new Set(server.received.alice.map((event) => event.channel));
    for (const channel of PERSONAL) {
      assert.ok(channels.has(channel), `Alice is sent ${channel}`);
    }
  });

  for (const channel of PERSONAL) {
    it(`sends no one else ${channel}`, () => {
      for (const user of OTHERS) {
        const received = server.received[user].filter((event) => event.channel === channel);
        assert.equal(received.length, 0, `${user} is sent ${received.length}, the first: ${JSON.stringify(received[0])?.slice(0, 300)}`);
      }
    });
  }

  it('sends no one else anything that names something of Alice’s', () => {
    for (const user of OTHERS) {
      const hers = server.received[user].filter(mentionsAlice);
      assert.deepEqual([...new Set(hers.map((event) => event.channel))], [], `${user}: ${JSON.stringify(hers[0])?.slice(0, 300)}`);
    }
  });

  it('takes the end of a job that ends by itself on a user’s computer', async () => {
    const threadId = await server.createThread('alice', 'a job');
    server.forgetEvents();
    // An error thrown while the computer's message is handled has no caller: it fails this test, and would stop a server.
    const { runtimeId } = await server.runJobOnOwnComputer('alice', threadId, `${ALICE_MARK}-ending-job`, 'by-itself');
    await server.chatAtRest('alice', threadId);
    await server.call('alice', 'compute:remove', runtimeId);
    for (const user of OTHERS) {
      assert.deepEqual(server.received[user].filter(mentionsAlice), [], `what ${user} is sent`);
    }
  });
});
