/**
 * The calls that act on a chat or a job by its id alone. Another user naming one must be refused, whether or not the chat is in
 * memory, and its owner must still be able to open the chat afterwards.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE_MARK, pick, TwoUsers, waitUntil, type User } from '../support/two-users';

const OTHERS = ['bob', 'local'] as const;

/** What is passed with a chat's id. */
const BY_CHAT: Record<string, (queuedId: string) => unknown[]> = {
  'queue:remove': (queuedId) => [queuedId],
  'queue:sendNow': (queuedId) => [queuedId],
  'queue:clear': () => [],
  'queue:release': (queuedId) => [queuedId],
  'queue:resume': () => [],
  'subagent:steer': () => ['a-task', 'words from another user'],
  'jobs:clear': () => []
};

interface Snapshot {
  state: { blocks: unknown[]; queue?: { items: { id: string; text: string }[]; isPaused?: boolean } };
}

async function assertOpensAndHolds(server: TwoUsers, threadId: string): Promise<Snapshot['state']> {
  const hers = await server.attempt('alice', 'chat:snapshot', threadId);
  assert.ok(hers.isOk, `Alice cannot open her chat: ${hers.isOk ? '' : hers.error}`);
  const { state } = hers.value as Snapshot;
  assert.match(JSON.stringify(state.blocks), /alicemark-message/, 'Alice’s chat opens without her message');

  return state;
}

async function assertRefused(server: TwoUsers, user: User, channel: string, ...args: unknown[]): Promise<void> {
  const answer = await server.attempt(user, channel, ...args);
  assert.equal(answer.isOk, false, `${channel} is not refused to ${user}: ${JSON.stringify(answer)}`);
}

describe('a chat id or job id of Alice’s, named by another user while the chat is in memory', () => {
  let server: TwoUsers;

  before(async () => {
    server = await TwoUsers.start();
    await server.useOwnProvider('alice');
  });

  after(async () => {
    server?.outside.releaseAll();
    await server?.close();
  });

  for (const [channel, rest] of Object.entries(BY_CHAT)) {
    for (const user of OTHERS) {
      it(`refuses ${channel} from ${user}`, async () => {
        const threadId = await server.createThread('alice', channel);
        const hold = server.outside.hold((request) => request.url.endsWith('/chat/completions'));
        try {
          server.trackChat('alice', threadId);
          assert.equal(await server.call('alice', 'chat:submit', threadId, `${ALICE_MARK}-message`, []), 'sent');
          // The request held may still be one for the chat before, so her message is waited for too.
          await waitUntil(async () => {
            const chat = await server.call('alice', 'chat:snapshot', threadId);

            return hold.held.length > 0 && JSON.stringify(chat).includes(`${ALICE_MARK}-message`);
          }, 'the model is asked');
          assert.equal(await server.call('alice', 'chat:submit', threadId, `${ALICE_MARK}-waiting`, []), 'queued');
          const { queue } = await assertOpensAndHolds(server, threadId);
          const queued = queue?.items ?? [];
          assert.equal(queued.length, 1, 'Alice has a message waiting');

          const answer = await server.attempt(user, channel, threadId, ...rest(queued[0].id));
          const state = await assertOpensAndHolds(server, threadId);

          assert.deepEqual(state.queue?.items ?? [], queued, `${user} changed what is waiting in Alice’s chat`);
          assert.equal(answer.isOk, false, `${channel} is not refused to ${user}: ${JSON.stringify(answer)}`);
        } finally {
          hold.release();
          // What was queued runs before the next test holds the model again.
          await waitUntil(() => server.outside.isQuiet(), 'the run has ended');
        }
      });
    }
  }

  for (const channel of ['jobs:output', 'jobs:kill']) {
    for (const user of OTHERS) {
      it(`refuses ${channel} from ${user}`, async () => {
        const threadId = await server.createThread('alice', channel);
        await server.chat('alice', threadId, `${ALICE_MARK}-message`);
        const job = await server.runJobOnOwnComputer('alice', threadId, `${ALICE_MARK}-running-job`, 'left-running');
        try {
          const answer = await server.attempt(user, channel, job.jobId, ...(channel === 'jobs:output' ? [0] : []));
          // Alice's own call reaches the computer after theirs.
          await server.call('alice', 'jobs:output', job.jobId, 0);
          const jobs = await server.call<{ status: string }[]>('alice', 'jobs:list', threadId);

          assert.equal(answer.isOk, false, `${channel} is not refused to ${user}: ${JSON.stringify(answer)}`);
          assert.deepEqual(
            jobs.map((entry) => entry.status),
            ['running']
          );
          await assertOpensAndHolds(server, threadId);
        } finally {
          await server.call('alice', 'compute:remove', job.runtimeId);
        }
      });
    }
  }
});

describe('a chat id or job id of Alice’s, named by another user just after a restart', () => {
  let server: TwoUsers;
  const chats = new Map<string, string>();
  let jobId: string;

  before(async () => {
    server = await TwoUsers.start();
    await server.useOwnProvider('alice');
    for (const channel of Object.keys(BY_CHAT)) {
      for (const user of OTHERS) {
        const threadId = await server.createThread('alice', channel);
        await server.chat('alice', threadId, `${ALICE_MARK}-message`);
        chats.set(`${user} ${channel}`, threadId);
      }
    }

    const jobThread = await server.createThread('alice', 'jobs');
    await server.chat('alice', jobThread, `${ALICE_MARK}-message`);
    chats.set('jobs', jobThread);
    jobId = await pick(server.runJobOnOwnComputer('alice', jobThread, `${ALICE_MARK}-stopped-job`, 'stopped'), 'jobId');
    // No chat is in memory after this.
    await server.restart();
  });

  after(async () => {
    await server?.close();
  });

  for (const [channel, rest] of Object.entries(BY_CHAT)) {
    for (const user of OTHERS) {
      it(`refuses ${channel} from ${user} and leaves Alice her chat`, async () => {
        const threadId = chats.get(`${user} ${channel}`)!;
        const answer = await server.attempt(user, channel, threadId, ...rest('no-such-message'));
        await assertOpensAndHolds(server, threadId);
        assert.equal(answer.isOk, false, `${channel} is not refused to ${user}: ${JSON.stringify(answer)}`);
      });
    }
  }

  // Jobs are not kept over a restart, so these only say that an old id reads nothing and harms nothing.
  it('does nothing for a job id from before', async () => {
    for (const user of OTHERS) {
      await assertRefused(server, user, 'jobs:output', jobId, 0);
      await server.attempt(user, 'jobs:kill', jobId);
    }

    await assertOpensAndHolds(server, chats.get('jobs')!);
  });
});
