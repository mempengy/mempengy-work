/** What one user could do to another, each as a test of its own: the sweep finds them by channel, these say what goes wrong. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE_MARK, mentionsAlice, pick, REMEMBER, TwoUsers, type User } from '../support/two-users';

const COMPLETE_HAT = { color: 3, short: 'An expert.', prompt: 'You are an expert.' };

interface Connected {
  keys: Record<string, boolean>;
}

describe('one user’s things, against another user', () => {
  let server: TwoUsers;
  let threadId: string;

  before(async () => {
    server = await TwoUsers.start();
    await server.useOwnProvider('alice');
    await server.useOwnProvider('bob');
    threadId = await server.createThread('alice', `${ALICE_MARK}-chat`);
    await server.chat('alice', threadId, `${ALICE_MARK}-message`);
  });

  after(async () => {
    await server?.close();
  });

  const isConnected = async (user: User, provider: string) =>
    pick(server.call<Connected>(user, 'settings:get'), 'keys').then((keys) => keys[provider] === true);

  const hasGitHub = async (user: User) =>
    pick(server.call<{ githubAuth: { connected?: boolean; status?: string; account?: string } }>(user, 'contrib:code-review:getConfig'), 'githubAuth');

  it('keeps a memory note out of another user’s settings file', async () => {
    const notesThread = await server.createThread('alice', 'notes');
    await server.chat('alice', notesThread, `${REMEMBER}${ALICE_MARK}-memory-note`);
    const bobThread = await server.createThread('bob', 'notes');
    await server.chat('bob', bobThread, `${REMEMBER}bob likes tea`);

    assert.ok(
      server.ownFiles('alice').some((file) => file.text.includes(`${ALICE_MARK}-memory-note`)),
      'Alice’s note is in a file of hers'
    );
    for (const user of ['bob', 'local'] as const) {
      const holding = server.ownFiles(user).filter((file) => mentionsAlice(file.text));
      assert.deepEqual(
        holding.map((file) => file.path),
        [],
        `${user}’s files that hold something of Alice’s`
      );
    }
  });

  it('shows a custom expert to its owner only', async () => {
    await server.call('alice', 'contrib:huddle:saveHat', { ...COMPLETE_HAT, name: `${ALICE_MARK}-expert` });
    for (const user of ['bob', 'local'] as const) {
      assert.ok(!mentionsAlice(await server.call(user, 'contrib:huddle:listHats')), `${user} is shown Alice’s expert`);
    }
  });

  it('keeps each user’s huddle settings apart', async () => {
    const before = await server.call('bob', 'contrib:huddle:settings');
    await server.call('alice', 'contrib:huddle:updateSettings', { isEnabled: true, budget: 777_000 });
    assert.deepEqual(await server.call('bob', 'contrib:huddle:settings'), before);
  });

  it('keeps one user’s usage limits from another on the same provider', async () => {
    // Bob has a key for the same provider, set before Alice uses hers: setting a key forgets what was reported.
    await server.call('bob', 'settings:setKey', 'openai', 'key-of-bob');
    await server.call('alice', 'settings:setKey', 'openai', `${ALICE_MARK}-openai-key`);
    await server.call('alice', 'settings:update', { activeModel: 'openai:gpt-5' });
    await server.chat('alice', await server.createThread('alice', 'limits'), 'hello');
    const hers = await server.call('alice', 'providers:usage', 'openai', false);
    assert.match(JSON.stringify(hers), /424242/, 'Alice is shown her own limit');
    for (const isForced of [false, true]) {
      assert.doesNotMatch(JSON.stringify(await server.call('bob', 'providers:usage', 'openai', isForced)), /424242/, 'Bob is shown Alice’s limit');
    }
  });

  it('keeps a provider sign-in that is under way out of another user’s sight and reach', async () => {
    server.outside.signingIn = 'alice';
    server.outside.unfinishedSignIns.add('alice');
    const pending = await server.call<{ userCode?: string }>('alice', 'providers:startDeviceAuth', 'opencode-go');
    assert.equal(pending.userCode, `${ALICE_MARK}-CODE`);
    server.forgetEvents();

    await server.attempt('bob', 'providers:openAuthUrl', 'opencode-go');
    const shownToBob = server.received.bob.filter(mentionsAlice);
    await server.attempt('bob', 'providers:cancelDeviceAuth', 'opencode-go');
    server.outside.unfinishedSignIns.delete('alice');

    assert.deepEqual(shownToBob, [], 'Bob’s window is sent the page with Alice’s code');
    // The provider says to ask every second: a sign-in that is still wanted is done well within this.
    await waitForSignIn(() => isConnected('alice', 'opencode-go'), 'Alice’s sign-in completes after Bob cancels his own');
  });

  it('runs two sign-ins to one provider side by side', async () => {
    server.outside.unfinishedSignIns.add('bob');
    server.outside.unfinishedSignIns.add('local');
    server.outside.signingIn = 'bob';
    await server.call('bob', 'providers:startDeviceAuth', 'opencode');
    server.outside.signingIn = 'local';
    await server.call('local', 'providers:startDeviceAuth', 'opencode');
    server.outside.unfinishedSignIns.clear();

    await waitForSignIn(async () => (await isConnected('bob', 'opencode')) && (await isConnected('local', 'opencode')), 'both sign-ins complete');
  });

  it('renews each user’s code review sign-in with their own token', async () => {
    for (const user of ['alice', 'bob'] as const) {
      server.outside.signingIn = user;
      await server.call(user, 'contrib:code-review:startGitHubSignIn');
      await waitForSignIn(async () => JSON.stringify(await hasGitHub(user)).includes('-login'), `${user} is signed in to GitHub`);
    }

    const hold = server.outside.hold((request) => request.url.endsWith('/oauth/access_token') && request.body.includes('refresh_token'));
    const hers = server.call('alice', 'contrib:code-review:listGitHubRepos');
    await waitForSignIn(async () => hold.held.length === 1, 'Alice’s token is being renewed');
    const his = server.call('bob', 'contrib:code-review:listGitHubRepos');
    // Bob's renewal is his own request. When it never comes, what he is answered says why.
    await waitForSignIn(async () => hold.held.length === 2, 'Bob’s token is being renewed', 1_000).catch(() => undefined);
    hold.release();

    assert.match(JSON.stringify(await hers), new RegExp(`access-${ALICE_MARK}-alice-\\d+/repository`));
    assert.match(JSON.stringify(await his), /access-bob-\d+\/repository/, 'Bob’s repositories are asked for with his token');
  });

  it('lets no one else delete a user’s chat, or anything kept with it', async () => {
    const kept = await server.createThread('alice', `${ALICE_MARK}-kept`);
    await server.chat('alice', kept, `${ALICE_MARK}-kept-message`);
    await server.call('alice', 'contrib:scratchpad:write', kept, `${ALICE_MARK}-scratchpad`);
    for (const user of ['bob', 'local'] as const) {
      await server.attempt(user, 'threads:delete', kept);
      assert.match(JSON.stringify(await server.call('alice', 'chat:snapshot', kept)), /kept-message/, `${user} emptied Alice’s open chat`);
      assert.equal(await server.call('alice', 'contrib:scratchpad:read', kept), `${ALICE_MARK}-scratchpad`, `${user} removed the chat’s scratchpad`);
    }
  });

  it('keeps a user’s experts and teams when another user deletes a chat of their own', async () => {
    const hat = await server.call<{ id: string }>('alice', 'contrib:huddle:saveHat', { ...COMPLETE_HAT, name: `${ALICE_MARK}-kept-expert` });
    await server.call('alice', 'contrib:huddle:saveTeam', { name: `${ALICE_MARK}-kept-team`, hatIds: [hat.id] });
    await server.call('bob', 'threads:delete', await server.createThread('bob', 'bob’s chat'));

    assert.match(JSON.stringify(await server.call('alice', 'contrib:huddle:listHats')), /kept-expert/, 'Alice’s expert is gone');
    assert.match(JSON.stringify(await server.call('alice', 'contrib:huddle:listTeams')), /kept-team/, 'Alice’s team is gone');
  });

  it('lets no one else change how a user’s chat works', async () => {
    await server.attempt('bob', 'threads:setMode', threadId, 'huddle', true);
    const chats = await server.call<{ id: string; modes: string[] }[]>('alice', 'threads:list');
    assert.deepEqual(chats.find((chat) => chat.id === threadId)?.modes, []);
  });

  it('lets no one else add documents or comments to a user’s chat', async () => {
    const docId = await pick(server.call<{ id: number }>('alice', 'artifacts:new', threadId, 'doc'), 'id');
    const comment = await server.attempt('bob', 'comments:add', threadId, docId, { quote: 'words' }, 'from bob');
    await server.attempt('bob', 'artifacts:new', threadId, 'doc');

    assert.equal(comment.isOk, false, 'Bob’s comment on Alice’s document is taken');
    const found = await server.call<{ threadId: string; id: number }[]>('alice', 'artifacts:search', '', 'work');
    assert.deepEqual(
      found.filter((hit) => hit.threadId === threadId).map((hit) => hit.id),
      [docId],
      'documents found in Alice’s chat'
    );
  });

  it('keeps a user’s chats and documents out of another user’s search', async () => {
    for (const user of ['bob', 'local'] as const) {
      assert.ok(!mentionsAlice(await server.call(user, 'threads:search', 'message')), `${user} finds Alice’s messages`);
      assert.ok(!mentionsAlice(await server.call(user, 'artifacts:search', 'document', 'work')), `${user} finds Alice’s documents`);
    }
  });

  it('keeps a job on a user’s computer from being read, stopped or cleared by another', async () => {
    const jobThread = await server.createThread('alice', 'jobs');
    const running = await server.runJobOnOwnComputer('alice', jobThread, `${ALICE_MARK}-running-job`, 'left-running');
    const read = await server.attempt('bob', 'jobs:output', running.jobId, 0);
    await server.attempt('bob', 'jobs:kill', running.jobId);
    await server.attempt('bob', 'jobs:clear', jobThread);
    // Alice's own call goes to the computer after Bob's, so what Bob asked of it has arrived when this is answered.
    await server.call('alice', 'jobs:output', running.jobId, 0);
    const jobs = await server.call<{ status: string; isCleared?: boolean }[]>('alice', 'jobs:list', jobThread);
    await server.call('alice', 'compute:remove', running.runtimeId);

    assert.ok(!mentionsAlice(read), 'Bob reads what Alice’s command printed');
    assert.deepEqual(
      jobs.map((job) => ({ status: job.status, isCleared: !!job.isCleared })),
      [{ status: 'running', isCleared: false }]
    );
  });
});

/** As `waitUntil`, but a sign-in that never happens fails with what was waited for and not much later. */
async function waitForSignIn(isDone: () => Promise<boolean>, what: string, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await isDone())) {
    assert.ok(Date.now() < deadline, what);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
