// One container per user (docs/user-scopes.md): how containers open and close, and that two users of one server share nothing.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { bootCore, type CoreRuntime } from '@mempengy/server/boot-core';
import { runAsServerUser } from '@mempengy/server/boot-user';
import { getUser, runAsUser } from '@mempengy/server/identity';
import { TurnKeys } from '@mempengy/server/turn-keys';
import { routeToUsers } from '@mempengy/core/boot/routing';
import { watchRemoteJobs } from '@mempengy/core/boot/services';
import type { AppUserContainer, ProcessScope } from '@mempengy/core/boot/user';
import { Changed } from '@mempengy/core/changes';
import { JobManager } from '@mempengy/core/jobs';
import { UserContainers, type UserContainer } from '@mempengy/core/boot/user-containers';
import { runAsOwner } from '@mempengy/core/ownership';
import { ownerDirectory } from '@mempengy/core/owned-stores';
import { createNodePlatform } from '@mempengy/core/platform';
import { appPaths } from '@mempengy/core/paths';
import { Settings } from '@mempengy/core/settings';
import { openOwnedFeatureDatabase } from '@mempengy/core/contrib-host/feature-ownership';
import { openLibrary } from '@mempengy/core/boot/library';
import { RunLeases } from '@mempengy/core/run-leases';
import { Shutdown } from '@mempengy/core/shutdown';
import { migrations as workerMigrations } from '@mempengy/features/worker/server/migrations';
import type { WorkerDatabase } from '@mempengy/features/worker/server/store';
import { createComputeRuntime, createLinkPair, RuntimeRegistry } from '@mempengy/core/workspace/remote';
import { UNSANDBOXED } from '../support/workspace-suite';

const ALICE = 'hub:alice';
const BOB = 'hub:bob';

async function waitFor(isDone: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 200 && !(await isDone()); i++) {
    await sleep(25);
  }

  assert.ok(await isDone(), what);
}

/** Containers that only record what is done to them. */
function fakeContainers(options: ConstructorParameters<typeof UserContainers>[1] = {}) {
  const opened: string[] = [];
  const closed: string[] = [];
  const state = { isBusy: false, shouldFail: false, closeGate: Promise.resolve() };
  const containers = new UserContainers<UserContainer>(async (ownerId) => {
    await sleep(5);
    if (state.shouldFail) {
      throw new Error('cannot open');
    }

    const name = `${ownerId}#${opened.filter((each) => each.startsWith(ownerId)).length + 1}`;
    opened.push(name);

    return {
      ownerId: name,
      run: (work) => runAsOwner(ownerId, work),
      handlers: {},
      isBusy: () => state.isBusy,
      close: async () => {
        await state.closeGate;
        closed.push(name);
      }
    };
  }, options);

  return { containers, opened, closed, state };
}

describe('user containers', () => {
  it('opens one container however many ask at once', async () => {
    const { containers, opened } = fakeContainers();
    const [first, second] = await Promise.all([containers.of('a'), containers.of('a')]);

    assert.equal(first, second);
    assert.deepEqual(opened, ['a#1']);
    assert.equal(containers.ifOpen('a'), first);
    assert.equal(containers.ifOpen('b'), undefined);
  });

  it('does not keep an opening that failed', async () => {
    const { containers, state } = fakeContainers();
    state.shouldFail = true;
    await assert.rejects(containers.of('a'), /cannot open/);
    assert.deepEqual(containers.all(), []);

    state.shouldFail = false;
    const reopened = await containers.of('a');
    assert.equal(reopened.ownerId, 'a#1');
  });

  it('closes a container left idle, but not one that is busy or kept open', async () => {
    const { containers, closed, state } = fakeContainers({ idleMs: 30, keptOpen: ['kept'] });
    await containers.of('kept');
    state.isBusy = true;
    await containers.of('a');
    await sleep(100);
    assert.deepEqual(closed, []);

    state.isBusy = false;
    await waitFor(() => closed.length === 1, 'the idle container closes');
    assert.deepEqual(closed, ['a#1']);
    await containers.closeAll();
  });

  it('does not close a container while a call is in it', async () => {
    const { containers, closed } = fakeContainers({ idleMs: 20 });
    let finish = () => undefined as void;
    const call = containers.use('a', () => new Promise<void>((resolve) => (finish = resolve)));
    await sleep(100);
    assert.deepEqual(closed, []);

    finish();
    await call;
    await waitFor(() => closed.length === 1, 'it closes once the call is over');
  });

  it('gives a call that arrives while closing a fresh container, after the old one is gone', async () => {
    const { containers, opened, closed, state } = fakeContainers({ idleMs: 10 });
    let finishClosing = () => undefined as void;
    state.closeGate = new Promise((resolve) => (finishClosing = resolve));
    await containers.of('a');
    await waitFor(() => containers.ifOpen('a') === undefined, 'the close starts');
    const later = containers.of('a');
    await sleep(30);
    assert.deepEqual(opened, ['a#1'], 'nothing new is opened while the old one is closing');

    state.closeGate = Promise.resolve();
    finishClosing();
    const next = await later;
    assert.equal(next.ownerId, 'a#2');
    assert.deepEqual(closed, ['a#1']);
    await containers.closeAll();
  });

  it('closes them all at shutdown and opens no more', async () => {
    const { containers, closed } = fakeContainers();
    await containers.of('a');
    const opening = containers.of('b');
    await containers.closeAll();

    assert.deepEqual([...closed].sort(), ['a#1', 'b#1']);
    await opening;
    await assert.rejects(containers.of('c'), /shutting down/);
  });

  it('opens outside the request that asked, so nothing of the request is kept', async () => {
    const request = new AsyncLocalStorage<string>();
    let seen: string | undefined = 'not opened';
    const containers = new UserContainers<UserContainer>(async (ownerId) => {
      seen = request.getStore();

      return { ownerId, run: (work) => work(), handlers: {}, isBusy: () => false, close: async () => undefined };
    });

    await request.run('lent key', () => containers.of('a'));
    assert.equal(seen, undefined);
  });
});

type Told = { channel: string; payload: unknown };

/** A server, and a window for each user that keeps what it is told. */
async function startServer(dir: string) {
  const { platform, events } = createNodePlatform({ appVersion: 'test', secretKey: 'test-key' });
  const core = await bootCore({ dataDir: dir, platform, events });
  const told = new Map<string, Told[]>();
  for (const ownerId of ['local', ALICE, BOB]) {
    const inbox: Told[] = [];
    told.set(ownerId, inbox);
    events.register({ id: ownerId, ownerId, send: (channel, payload) => inbox.push({ channel, payload }) > 0 });
  }

  return { core, toldTo: (ownerId: string) => told.get(ownerId)! };
}

const isHuddleOn = async (core: CoreRuntime, ownerId: string) => {
  const settings = await call<{ isEnabled: boolean }>(core, ownerId, huddle('settings'));

  return settings.isEnabled;
};

const isExpertOf = async (core: CoreRuntime, ownerId: string, name: string) => {
  const experts = await call<{ name: string }[]>(core, ownerId, huddle('listHats'));

  return experts.some((expert) => expert.name === name);
};

const call = <Result>(core: CoreRuntime, ownerId: string, channel: string, ...args: unknown[]) =>
  runAsOwner(ownerId, async () => (await core.handlers[channel](ownerId, ...args)) as Result);

const huddle = (name: string) => `contrib:huddle:${name}`;

describe('two users of one server', () => {
  it('keeps settings, huddle settings and experts apart, through a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-users-'));
    const hat = { name: 'Alice’s expert', color: 2, short: 'Hers alone', prompt: 'Help Alice.' };
    let server = await startServer(dir);
    try {
      let { core } = server;
      await call(core, ALICE, 'settings:update', { userInstructions: 'Answer as Alice likes.' });
      const bobs = await call<{ userInstructions?: string }>(core, BOB, 'settings:get');
      assert.doesNotMatch(JSON.stringify(bobs), /as Alice likes/);

      await call(core, ALICE, huddle('updateSettings'), { isEnabled: true });
      assert.equal(await isHuddleOn(core, BOB), false);

      await call(core, ALICE, huddle('saveHat'), hat);
      assert.ok(await isExpertOf(core, ALICE, hat.name));
      assert.ok(!(await isExpertOf(core, BOB, hat.name)));

      await core.shutdown();
      server = await startServer(dir);
      core = server.core;
      assert.ok(await isExpertOf(core, ALICE, hat.name), 'her expert is still there after a restart');
      assert.ok(!(await isExpertOf(core, BOB, hat.name)));
      assert.ok(!(await isExpertOf(core, 'local', hat.name)));
      assert.equal(await isHuddleOn(core, ALICE), true);
    } finally {
      await server.core.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refreshes each user’s provider token with their own, both at once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-users-'));
    const { platform } = createNodePlatform({ appVersion: 'test', secretKey: 'test-key' });
    const settingsOf = (ownerId: string) =>
      new Settings(
        ownerDirectory(appPaths(dir, join(dir, 'cache')).config, ownerId),
        platform.cipher,
        () => ({ available: false, label: '' }),
        () => []
      );
    for (const ownerId of [ALICE, BOB]) {
      settingsOf(ownerId).setCredential('opencode-go', {
        kind: 'oauth',
        accessToken: `old-of-${ownerId}`,
        refreshToken: `refresh-of-${ownerId}`,
        expiresAt: 0
      });
    }

    const refreshed: string[] = [];
    let release = () => undefined as void;
    const bothAsked = new Promise<void>((resolve) => (release = resolve));
    mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const body = await request.text();
      const token = /refresh-of-hub:[a-z]+/.exec(decodeURIComponent(body))?.[0];
      if (!token) {
        return Response.json({}, { status: 404 });
      }

      refreshed.push(token);
      // Neither refresh is answered until both are under way, so one cannot stand in for the other.
      if (refreshed.length === 2) {
        release();
      }

      await bothAsked;

      return Response.json({ access_token: `new-for-${token}`, refresh_token: token, expires_in: 3600 });
    });
    const { core } = await startServer(dir);
    try {
      await Promise.all([ALICE, BOB].map((ownerId) => call(core, ownerId, 'providers:usage', 'opencode-go', true)));

      assert.deepEqual([...refreshed].sort(), [`refresh-of-${ALICE}`, `refresh-of-${BOB}`]);
      for (const ownerId of [ALICE, BOB]) {
        const credential = settingsOf(ownerId).getCredential('opencode-go');
        assert.equal(credential?.kind === 'oauth' && credential.accessToken, `new-for-refresh-of-${ownerId}`);
      }
    } finally {
      await core.shutdown();
      mock.restoreAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps a provider sign-in to the user who started it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-users-'));
    mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(new Request(input, init).url);

      return url.pathname.endsWith('/auth/device/code')
        ? Response.json({ device_code: 'device', user_code: 'ALICE-CODE', verification_uri: '/console/device', expires_in: 600, interval: 60 })
        : Response.json({ error: 'authorization_pending' }, { status: 400 });
    });
    const { core, toldTo } = await startServer(dir);
    const statesToldTo = (ownerId: string) =>
      toldTo(ownerId)
        .filter((each) => each.channel === 'providers:authState')
        .map((each) => (each.payload as { status: string }).status);
    try {
      await call(core, ALICE, 'providers:startDeviceAuth', 'opencode-go');
      await call(core, BOB, 'providers:cancelDeviceAuth', 'opencode-go');

      assert.deepEqual(statesToldTo(ALICE), ['pending'], 'she is told, and his cancel does not end her sign-in');
      assert.ok(!statesToldTo(BOB).includes('pending'));
      assert.deepEqual(statesToldTo('local'), []);
      assert.doesNotMatch(JSON.stringify(await call(core, BOB, 'settings:get')), /ALICE-CODE/);
      await call(core, ALICE, 'providers:cancelDeviceAuth', 'opencode-go');
    } finally {
      await core.shutdown();
      mock.restoreAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves a worker another server is running as it is when the user’s container opens', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-users-'));
    /** The worker records, read and written beside the server, which is down. */
    const withWorkerDatabase = async <Result>(
      work: (database: Awaited<ReturnType<typeof openOwnedFeatureDatabase<WorkerDatabase>>>, leases: RunLeases) => Promise<Result>
    ) => {
      const shutdown = new Shutdown();
      const library = await openLibrary(appPaths(dir, join(dir, 'cache')), shutdown);
      try {
        return await runAsOwner(ALICE, async () => {
          const database = await openOwnedFeatureDatabase<WorkerDatabase>(library.openFeature, 'worker', workerMigrations);
          try {
            return await work(database, new RunLeases(library.appDb, { holderId: 'server-a' }));
          } finally {
            await database.close();
          }
        });
      } finally {
        await shutdown.run();
      }
    };

    let server = await startServer(dir);
    try {
      const chats: string[] = [];
      for (let i = 0; i < 3; i++) {
        const thread = await call<{ id: string }>(server.core, ALICE, 'threads:create');
        chats.push(thread.id);
      }

      const [parent, held, abandoned] = chats;
      await server.core.shutdown();
      await withWorkerDatabase(async (database, leases) => {
        for (const threadId of [held, abandoned]) {
          const worker = { thread_id: threadId, parent_thread_id: parent, name: threadId, branch: 'b', path: dir, base_commit: 'c' };
          await database.kysely
            .insertInto('workers')
            .values({ ...worker, status: 'running', summary: '', notified: 0, created_at: 1 })
            .execute();
        }

        await leases.acquire(held);
      });

      server = await startServer(dir);
      await call(server.core, ALICE, 'settings:get');
      await server.core.shutdown();

      const rows = await withWorkerDatabase((database) => database.kysely.selectFrom('workers').select(['thread_id', 'status']).execute());
      const statuses = Object.fromEntries(rows.map((row) => [row.thread_id, row.status]));
      assert.deepEqual(statuses, { [held]: 'running', [abandoned]: 'interrupted' });
    } finally {
      await server.core.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tells a job on a user’s computer to that user only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-users-'));
    const folder = mkdtempSync(join(tmpdir(), 'pengy-users-folder-'));
    const { core, toldTo } = await startServer(dir);
    const registry = core.compute as RuntimeRegistry;
    const { runtimeId, credential } = await registry.issue(ALICE, 'laptop');
    const compute = createComputeRuntime({ dataDir: mkdtempSync(join(tmpdir(), 'pengy-users-compute-')), runtimeId });
    const jobEventsOf = (ownerId: string) => toldTo(ownerId).filter((each) => each.channel === 'jobs:event');
    try {
      const [near, far] = createLinkPair();
      registry.accept((await registry.authenticate(credential))!, near);
      compute.runtime.attach(far);
      const thread = await call<{ id: string }>(core, ALICE, 'threads:create');
      const job = await registry.runtimeFor(ALICE)!.workspace.jobs.start(thread.id, folder, 'echo hello; sleep 0.3', { sandbox: UNSANDBOXED });

      await waitFor(() => jobEventsOf(ALICE).length >= 2, 'she is told it started and ended');
      assert.deepEqual(jobEventsOf(BOB), []);
      assert.deepEqual(jobEventsOf('local'), []);
      await assert.rejects(call(core, BOB, 'jobs:output', job.id));
      await assert.rejects(call(core, BOB, 'jobs:kill', job.id));
      await assert.rejects(call(core, BOB, 'jobs:clear', thread.id));
      const output = await call<{ text: string }>(core, ALICE, 'jobs:output', job.id);
      assert.match(output.text, /hello/);
    } finally {
      compute.runtime.stop();
      compute.jobs.killAll();
      await core.shutdown();
      rmSync(dir, { recursive: true, force: true });
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

it('wakes a chat as its owner when a job on their computer ends, so the key they lent is found', async () => {
  const registry = new RuntimeRegistry({ graceMs: 100 });
  const jobs = new JobManager(() => undefined);
  const keys = new TurnKeys();
  const lend = { providerId: 'openai', key: 'alice-key', kind: 'apiKey' as const, model: 'desktop-openai:gpt-5' };
  const found: (string | undefined)[] = [];
  watchRemoteJobs(registry, jobs, () => ALICE);
  const containers = new UserContainers<AppUserContainer>(async (ownerId) => {
    // As the run coordinator does: the wake-up is a timer set while the container is told.
    const workFinished = (threadId: string) => void setTimeout(() => found.push(keys.keyOf(threadId, 'openai')?.key), 5);

    return {
      ownerId,
      run: (work: () => unknown) => runAsOwner(ownerId, work),
      scope: { parts: { runs: { runs: { workFinished } } } },
      isBusy: () => false,
      close: async () => undefined
    } as unknown as AppUserContainer;
  });
  const processScope = {
    models: { threads: { ownerOf: () => ALICE } },
    services: { jobs, runtimes: registry, git: { bind: () => undefined } },
    extensions: { plugins: { changed: new Changed() }, sharedSkills: { changed: new Changed() } }
  } as unknown as ProcessScope;
  routeToUsers(processScope, containers, new Shutdown());
  runAsOwner(ALICE, () => keys.grant('chat-of-alice', lend));

  const { runtimeId, credential } = await registry.issue(ALICE, 'laptop');
  const compute = createComputeRuntime({ dataDir: mkdtempSync(join(tmpdir(), 'pengy-users-compute-')), runtimeId });
  try {
    const [near, far] = createLinkPair();
    registry.accept((await registry.authenticate(credential))!, near);
    compute.runtime.attach(far);
    const folder = mkdtempSync(join(tmpdir(), 'pengy-users-folder-'));
    await registry.runtimeFor(ALICE)!.workspace.jobs.start('chat-of-alice', folder, 'sleep 0.3', { sandbox: UNSANDBOXED });

    await waitFor(() => found.length > 0, 'the chat is woken');
    assert.deepEqual(found, ['alice-key']);
    assert.equal(keys.keyOf('chat-of-alice', 'openai'), undefined, 'and is not found with nobody acting');
  } finally {
    compute.runtime.stop();
    compute.jobs.killAll();
    registry.revokeAll();
  }
});

it('answers who is signed in with the owner of the work, not the local user', () => {
  const alice = { issuer: 'hub', id: ALICE, sessionGeneration: 'one', claims: { group: 'staff' } };
  const bob = { issuer: 'hub', id: BOB, sessionGeneration: 'two', claims: {} };

  assert.equal(
    runAsServerUser(ALICE, () => getUser().id),
    ALICE
  );
  assert.equal(
    runAsUser(alice, () => runAsServerUser(ALICE, () => getUser())),
    alice,
    'their own request keeps its claims'
  );
  const inside = runAsUser(bob, () => runAsServerUser(ALICE, () => getUser()));
  assert.equal(inside.id, ALICE);
  assert.deepEqual(inside.claims, {});
  assert.equal(
    runAsServerUser('local', () => getUser().id),
    'local'
  );
});
