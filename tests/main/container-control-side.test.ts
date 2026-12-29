// What the control plane answers by itself: signing a provider in, each feature's data, the `live` calls while no container runs, and
// telling the container of every kind of change.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CORE_PLACEMENT } from '@mempengy/core/container/placement';
import type { NoticeTopic } from '@mempengy/core/container/protocol';
import { runAsOwner } from '@mempengy/core/ownership';
import { channelOf, type Placement } from '@mempengy/shared/contrib';
import { contracts } from '@mempengy/shared/features/registry';
import { containerWith, startControlPlane, type TestControlPlane } from '../support/control-plane';
import { connectEvents, until } from '../support/event-socket';

const ask = <Result>(plane: TestControlPlane, ownerId: string, channel: string, ...args: unknown[]) =>
  plane.answer({ ownerId, senderId: 'window', channel, args }) as Promise<Result>;

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

interface Asked {
  url: URL;
  authorization: string | null;
}

/** Stands in for every service outside: what it is asked is kept. */
function standIn() {
  const asked: Asked[] = [];
  const answer: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    asked.push({ url, authorization: request.headers.get('authorization') });
    if (request.headers.get('authorization') === 'Bearer wrong-key') {
      return json({ error: { message: 'no' } }, 401);
    }

    if (url.pathname.endsWith('/device/code')) {
      const page = url.hostname === 'github.com' ? { verification_uri: 'https://github.com/login/device' } : { verification_uri_complete: '/device?code=ABCD' };

      return json({ device_code: 'device', user_code: 'ABCD', interval: 1, expires_in: 60, ...page });
    }

    if (url.pathname.endsWith('/device/token') || url.pathname.endsWith('/access_token')) {
      return json({ access_token: 'signed-in-token', refresh_token: 'signed-in-refresh', token_type: 'bearer', expires_in: 3600 });
    }

    if (url.pathname.endsWith('/api/user')) {
      return json({ email: 'alice@example.com' });
    }

    if (url.hostname === 'api.github.com') {
      return url.pathname === '/user' ? json({ login: 'alice-hub' }) : json(url.pathname.startsWith('/search/') ? { items: [] } : []);
    }

    if (url.hostname === 'git.example') {
      return url.pathname.endsWith('/user') ? json({ username: 'alice-lab' }) : json([]);
    }

    // The shape a vendor answers in.
    // oxlint-disable-next-line eslint/id-denylist
    return json({ data: [{ id: 'gpt-5' }], models: [] });
  };

  return { fetch: answer, asked };
}

const storedOf = async (plane: TestControlPlane, ownerId: string) => {
  const rows = await runAsOwner(ownerId, () => plane.appDb.selectFrom('user_documents').select(['name', 'content']).execute());

  return { names: rows.map((row) => row.name), text: rows.map((row) => row.content).join('\n') };
};

test('a provider key is tried with the vendor, saved sealed, and refused when the vendor refuses it', async () => {
  const vendor = standIn();
  const plane = await startControlPlane('control_side', { fetch: vendor.fetch });

  await assert.rejects(ask(plane, 'alice', 'settings:setKey', 'openai', 'wrong-key'));
  const afterRefusal = await storedOf(plane, 'alice');
  assert.ok(!afterRefusal.names.includes('secrets.json/openai'));

  await ask(plane, 'alice', 'settings:setKey', 'openai', 'sk-right');
  assert.ok(vendor.asked.some((request) => request.authorization === 'Bearer sk-right'));
  const stored = await storedOf(plane, 'alice');
  assert.ok(stored.names.includes('secrets.json/openai'));
  assert.ok(!stored.text.includes('sk-right'), 'a key is kept unsealed');
  const settings = await ask(plane, 'alice', 'settings:get');
  assert.ok(!JSON.stringify(settings).includes('sk-right'));
});

test('a provider sign-in begun in a window is saved before the window hears that it worked', async () => {
  const vendor = standIn();
  const plane = await startControlPlane('control_side', { fetch: vendor.fetch });

  const pending = await ask<{ status: string; userCode: string }>(plane, 'alice', 'providers:startDeviceAuth', 'opencode');
  assert.deepEqual([pending.status, pending.userCode], ['pending', 'ABCD']);
  const states = () => plane.sent.filter((event) => event.channel === 'providers:authState').map((event) => (event.payload as { status: string }).status);
  await until(() => states().includes('authorized'));

  const stored = await storedOf(plane, 'alice');
  assert.ok(stored.names.includes('secrets.json/opencode'));
  assert.ok(!stored.text.includes('signed-in-token'), 'a token is kept unsealed');
});

/** For each feature method the control plane answers itself, the calls made of it: every one has to appear. */
const FEATURE_CALLS: Record<string, unknown[]> = {
  'codegraph:getSettings': [],
  'codegraph:setEnabled': [true],
  'codegraph:setDirName': ['.graph'],
  'code-review:getConfig': [],
  'code-review:setPreferences': [{ showPrivateNotes: false }],
  'code-review:listSkills': [],
  'code-review:listRecentSessions': [],
  'code-review:setFileViewed': [{ sessionId: 'git:/nowhere:a..b', filePath: 'a.ts', viewed: true }],
  'code-review:dismissPrivateNote': [{ sessionId: 'git:/nowhere:a..b', noteId: 'none' }],
  'code-review:signInGitHubWithToken': ['github-token'],
  'code-review:listGitHubRepos': [],
  'code-review:listGitHubPrs': [{ filter: 'authored' }],
  'code-review:startGitHubSignIn': [],
  'code-review:cancelSignIn': ['no-flow'],
  'code-review:signOutGitHub': [],
  'code-review:saveGitLabServer': [{ id: 'lab', baseUrl: 'https://git.example', clientId: 'client' }],
  'code-review:signInGitLabWithToken': [{ serverId: 'lab', token: 'gitlab-token' }],
  'code-review:listGitLabProjects': ['lab'],
  'code-review:listGitLabMrs': [{ serverId: 'lab', filter: 'authored' }],
  'code-review:startGitLabSignIn': ['lab'],
  'code-review:signOutGitLab': ['lab'],
  'code-review:removeGitLabServer': ['lab'],
  'huddle:settings': [],
  'huddle:updateSettings': [{}],
  'memory:list': [],
  'memory:remove': [1],
  'memory:clear': [],
  'scratchpad:setEnabled': [true],
  'scratchpad:isEnabled': [],
  'scratchpad:write': ['chat', 'a note'],
  'scratchpad:read': ['chat'],
  'web:settings': [],
  'web:setSearch': [{ provider: 'brave' }],
  'web:setKey': ['brave', 'search-key'],
  'web:clearKey': ['brave']
};

const LIVE_CALLS: Record<string, unknown[]> = {
  'agent:stop': ['chat'],
  'chat:attach': ['chat'],
  'chat:snapshot': ['chat'],
  'comments:delete': ['chat', 1],
  'jobs:clear': ['chat'],
  'jobs:kill': ['chat', 'job'],
  'jobs:list': ['chat'],
  'jobs:output': ['chat', 'job'],
  'mcp:list': [],
  'mcp:pending': ['chat'],
  'plugins:discard': ['none'],
  'plugins:staged': [],
  'plugins:state': [],
  'queue:clear': ['chat'],
  'queue:remove': ['chat', 'none'],
  'skills:discardGithub': ['none'],
  'skills:stagedGithub': [],
  'threads:delete': ['chat'],
  'threads:environment': ['chat'],
  'contrib:huddle:listHats': ['chat'],
  'contrib:huddle:saveHat': [{ name: 'Critic', initials: 'CR', color: 2, short: 'Doubts', prompt: 'Doubt it.' }],
  'contrib:huddle:promoteHat': ['chat', 'none'],
  'contrib:huddle:removeHat': ['none'],
  'contrib:huddle:listTeams': [],
  'contrib:huddle:saveTeam': [{ name: 'Team', hatIds: [] }],
  'contrib:huddle:removeTeam': ['none'],
  'contrib:huddle:get': ['chat'],
  'contrib:huddle:names': ['chat'],
  'contrib:huddle:focus': ['chat'],
  'contrib:huddle:clearFocus': ['chat'],
  'contrib:huddle:replying': ['chat'],
  'contrib:huddle:stopFollowUp': ['chat'],
  'contrib:huddle:stop': ['chat'],
  'contrib:huddle:forceStop': ['chat'],
  'contrib:worker:list': ['chat']
};

/** What is refused for want of what was never there, which is an answer too. */
const REFUSALS: Record<string, RegExp> = {
  'jobs:output': /No such job/,
  'contrib:huddle:promoteHat': /expert|hat|not found|Unknown/i,
  'contrib:huddle:saveTeam': /expert|hat|team/i
};

const placedIn = (...placements: Placement[]) => [
  ...Object.entries(CORE_PLACEMENT)
    .filter(([, where]) => placements.includes(where))
    .map(([channel]) => channel),
  ...contracts.flatMap((contract) =>
    Object.entries(contract.placement)
      .filter(([, where]) => placements.includes(where as Placement))
      .map(([method]) => channelOf(contract.id, method))
  )
];

async function chatNamed(plane: TestControlPlane, id: string) {
  await runAsOwner('alice', () =>
    plane.appDb.insertInto('threads').values({ id, title: 'T', model: 'm', mode: 'work', created_at: 1, updated_at: 1 }).execute()
  );
}

test('each feature’s data and sign-ins are answered without a container, by what the server may reach', async () => {
  const expected = placedIn('data', 'secret').filter((channel) => channel.startsWith('contrib:'));
  assert.deepEqual(
    expected.sort(),
    Object.keys(FEATURE_CALLS)
      .map((name) => `contrib:${name}`)
      .sort(),
    'a feature call without a case'
  );

  const outside = standIn();
  const plane = await startControlPlane('control_side', { fetch: outside.fetch });
  await chatNamed(plane, 'chat');
  const answers = new Map<string, unknown>();
  for (const [name, args] of Object.entries(FEATURE_CALLS)) {
    answers.set(name, await ask(plane, 'alice', `contrib:${name}`, ...args).catch((error: unknown) => assert.fail(`${name}: ${String(error)}`)));
  }

  assert.equal((answers.get('scratchpad:read') as string).trim(), 'a note');
  assert.equal(plane.started.length, 0);
  const hosts = new Set(outside.asked.map((request) => request.url.hostname));
  assert.ok(hosts.has('api.github.com') && hosts.has('git.example'), 'a sign-in went round the checked fetch');
  const stored = await storedOf(plane, 'alice');
  for (const secret of ['github-token', 'gitlab-token', 'search-key']) {
    assert.ok(!stored.text.includes(secret), `${secret} is kept unsealed`);
  }
});

test('every live call is answered from what is stored while no container runs', async () => {
  assert.deepEqual(placedIn('live').sort(), Object.keys(LIVE_CALLS).sort(), 'a live call without a case');

  const plane = await startControlPlane('control_side', { fetch: standIn().fetch });
  await chatNamed(plane, 'chat');
  // Deleting comes last: the others are about the chat.
  const calls = Object.entries(LIVE_CALLS).sort(([channel]) => (channel === 'threads:delete' ? 1 : -1));
  for (const [channel, args] of calls) {
    await ask(plane, 'alice', channel, ...args).catch((error: unknown) => {
      assert.match(String(error), REFUSALS[channel] ?? /$^/, channel);
    });
  }

  assert.equal(plane.started.length, 0, 'a container was started');
  assert.equal(await runAsOwner('alice', () => plane.stores.threads.get('chat')), null);
});

test('the container is told of each kind of change a window makes, and of none of its own', async () => {
  const plane = await startControlPlane('control_side', { fetch: standIn().fetch });
  await chatNamed(plane, 'chat');
  const start = await plane.leases.start('alice', { serverId: 'one', serverUrl: plane.url });
  assert.ok(start.isStarted);
  const container = await containerWith(plane.url, start.joinToken);
  // The hub learns of the container's connection when a call reaches it.
  const reached = plane.hub.call({ ownerId: 'alice', senderId: 'window', channel: 'files:tree', args: ['chat'] });
  const events = connectEvents(plane.url, container.headers);
  await until(() => events.calls().length === 1);
  events.answer(events.calls()[0], null);
  await reached;

  const notices = () => events.frames.flatMap((frame) => (frame.type === 'notice' ? [frame] : []));
  const told = async (topic: NoticeTopic, work: () => Promise<unknown>) => {
    const before = notices().length;
    await work();
    await until(() =>
      notices()
        .slice(before)
        .some((notice) => notice.topic === topic)
    );

    return notices()
      .slice(before)
      .find((notice) => notice.topic === topic)!.payload;
  };

  await told('settings', () => ask(plane, 'alice', 'instructions:setGlobal', 'new'));
  await told('connectors', () => ask(plane, 'alice', 'mcp:add', 'docs', { target: 'https://docs.example/mcp', secrets: [] }));
  await told('extensions', () => ask(plane, 'alice', 'skills:create', 'notes', 'Keeps notes', 'Write them down.', 'user'));
  await told('projects', () => ask(plane, 'alice', 'workspaces:create', 'Side'));
  const renamed = await told('chat', () => ask(plane, 'alice', 'threads:rename', 'chat', 'Renamed'));
  assert.partialDeepStrictEqual(renamed, { id: 'chat', chat: { title: 'Renamed' } });
  const credential = { label: 'Work', kind: 'github', host: 'git.example', secret: 'token' };
  await told('approvals', () => ask(plane, 'alice', 'gitCredentials:add', credential));

  const before = notices().length;
  await container.value('threads.setUsage', ['chat', { input: 1, limit: 2 }], randomUUID());
  await ask(plane, 'alice', 'instructions:setGlobal', 'newer');
  await until(() => notices().length > before);
  assert.ok(
    !notices()
      .slice(before)
      .some((notice) => notice.topic === 'chat'),
    'a container was told of its own write'
  );
  events.socket.close();
});
