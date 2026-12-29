/**
 * What is done when the server starts again. What each user reads back after a restart is in `two-users-sweep.test.ts`, which has
 * the arguments for every channel; these are the things that only show across a restart.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE_MARK, TwoUsers } from '../support/two-users';

describe('two users of a server that restarts', () => {
  // Only `data:clear`: a server does nothing about `data:reset` at its next start, so there would be nothing to see.
  it(`keeps Alice's chats and settings when another user clears the data`, async () => {
      const server = await TwoUsers.start();
      try {
        await server.useOwnProvider('alice');
        const threadId = await server.createThread('alice', `${ALICE_MARK}-chat`);
        await server.chat('alice', threadId, `${ALICE_MARK}-message`);

        // Refusing is as good as clearing only Bob's own things.
        await server.attempt('bob', 'data:clear');
        await server.restart();

        const chats = await server.attempt('alice', 'threads:list');
        assert.match(JSON.stringify(chats), /alicemark-chat/, 'Alice’s chat is gone');
        assert.match(JSON.stringify(await server.attempt('alice', 'settings:get')), /alicemark-provider/, 'Alice’s provider is gone');
      } finally {
        await server.close();
      }
  });

  // Just after a restart no chat is in memory. Whoever asks for one first must not be taken for its owner.
  for (const channel of ['threads:environment', 'jobs:list']) {
    it(`leaves Alice her chat when another user asks for it first through ${channel}`, async () => {
      const server = await TwoUsers.start();
      try {
        await server.useOwnProvider('alice');
        const threadId = await server.createThread('alice', `${ALICE_MARK}-chat`);
        await server.chat('alice', threadId, `${ALICE_MARK}-message`);
        await server.restart();

        const answer = await server.attempt('bob', channel, threadId);
        const hers = JSON.stringify(await server.attempt('alice', 'chat:snapshot', threadId));

        assert.match(hers, /alicemark-message/, 'Alice can no longer open her chat');
        assert.equal(answer.isOk, false, `Bob is answered about Alice’s chat: ${JSON.stringify(answer)}`);
      } finally {
        await server.close();
      }
    });
  }

  it('gives each user their own experts again, and no one else’s', async () => {
    const server = await TwoUsers.start();
    try {
      const hat = { color: 3, short: 'An expert.', prompt: 'You are an expert.' };
      await server.call('alice', 'contrib:huddle:saveHat', { ...hat, name: `${ALICE_MARK}-expert` });
      await server.call('bob', 'contrib:huddle:saveHat', { ...hat, name: 'expert-of-bob' });
      await server.restart();

      const names = async (user: 'alice' | 'bob' | 'local') => JSON.stringify(await server.call(user, 'contrib:huddle:listHats'));
      assert.match(await names('alice'), /alicemark-expert/, 'Alice’s expert is lost');
      assert.match(await names('bob'), /expert-of-bob/, 'Bob’s expert is lost');
      assert.doesNotMatch(await names('bob'), /alicemark/, 'Bob is shown Alice’s');
      assert.doesNotMatch(await names('local'), /alicemark|expert-of-bob/, 'the local user is shown theirs');
    } finally {
      await server.close();
    }
  });
});
