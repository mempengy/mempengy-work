// The two sides together with real processes: the built server on PostgreSQL, containers it starts, two people signed in over HTTP and
// WebSocket, a fake model vendor and a fake git host. Needs PENGY_TEST_POSTGRES_CREATE and to listen on 127.0.0.2:443.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as server from '../support/container-server';
import { startVendor } from '../support/fake-vendor';
import { GIT_HOST, startGitHost } from '../support/git-host';
import { createOwnDatabase, type OwnDatabase } from '../support/postgres';

const NAMES = ['alice', 'bob'] as const;
type Name = (typeof NAMES)[number];

interface Chat {
  projectId: string;
  threadId: string;
}

const skip = process.env.PENGY_TEST_POSTGRES_CREATE ? false : 'PENGY_TEST_POSTGRES_CREATE is not set';

describe('the server with a container for each person', { skip, timeout: 600_000 }, () => {
  const folder = mkdtempSync(join(tmpdir(), 'pengy-both-sides-'));
  const dataDir = join(folder, 'data');
  let database: OwnDatabase;
  let vendor: Awaited<ReturnType<typeof startVendor>>;
  let host: NonNullable<Awaited<ReturnType<typeof startGitHost>>>;
  let running: ReturnType<typeof server.startServer>;
  let second: ReturnType<typeof server.startServer> | undefined;
  let port = 0;
  let hub: ReturnType<typeof server.writeHubConfig>;
  let environment: NodeJS.ProcessEnv;
  const people = {} as Record<Name, server.Person>;
  const chats = {} as Record<Name, Chat>;

  const start = async () => {
    running = server.startServer({ port, hubConfig: hub.file, environment });
    await running.ready();
  };
  const log = () => running.output().slice(-6000);

  /** Sends a message and waits for the window to be told the answer. */
  async function say(person: server.Person, threadId: string, text: string, expected = `answer to: ${text.slice(0, 20)}`) {
    await person.call('chat:submit', threadId, text, []);
    await server.eventually(() => person.heard(threadId).includes(expected), `${person.name} to hear ${expected}`, log);
  }

  const snapshotOf = async (person: server.Person, threadId: string) => JSON.stringify(await person.call('chat:snapshot', threadId));

  const stoppedWhenIdle = () => server.eventually(() => server.containerProcesses(dataDir).length === 0, 'the idle containers to stop', log);

  before(async () => {
    await server.buildServer();
    database = (await createOwnDatabase())!;
    vendor = await startVendor();
    const started = await startGitHost(server.temporary(folder, 'git'));
    assert.ok(started, `${GIT_HOST}:443 cannot be listened on`);
    host = started;
    port = await server.freePort();
    hub = server.writeHubConfig(folder, `http://127.0.0.1:${port}`, NAMES);
    environment = {
      PATH: process.env.PATH,
      HOME: server.temporary(folder, 'home'),
      NODE_EXTRA_CA_CERTS: host.certificate,
      PENGY_AGENT_IN_CONTAINER: '1',
      PENGY_DATABASE_URL: database.url,
      PENGY_DATA_DIR: dataDir,
      PENGY_SECRET_KEY: 'both-sides-secret-key',
      PENGY_SESSION_KEY: 'both-sides-session-key',
      PENGY_PROVISIONER: 'process',
      PENGY_ALLOWED_INTERNAL_HOSTS: `127.0.0.1,${GIT_HOST}`,
      // A few seconds, so that the test sees an idle container stop.
      PENGY_IDLE_EXIT_MINUTES: '0.1',
      ...hub.environment
    };
    await start();
    for (const name of NAMES) {
      people[name] = await server.signIn(running.url, name, hub.tokens[name]);
    }
  });

  after(async () => {
    Object.values(people).forEach((person) => person.close());
    await second?.stop();
    await running?.stop();
    for (const pid of server.containerProcesses(dataDir)) {
      process.kill(pid, 'SIGKILL');
    }

    vendor?.close();
    host?.close();
    await database?.drop();
    rmSync(folder, { recursive: true, force: true });
  });

  it('gives each person a project from a git address and a chat that runs tools and streams its answer', async () => {
    for (const name of NAMES) {
      const person = people[name];
      host.createRepository(`${name}/app.git`, { 'readme.md': `the project of ${name}\n` });
      const git = await person.call<{ id: string }>('gitCredentials:add', {
        label: 'Host',
        kind: 'password',
        host: GIT_HOST,
        username: name,
        secret: `${name}-git-password`
      });
      // The project is cloned before any chat of it could ask.
      await person.call('gitCredentials:setAutoApproved', git.id, true);
      const added = await person.call<{ settings: { customProviders: { id: string }[] } }>(
        'providers:addCustom',
        'Fake',
        `${vendor.url}/v1`,
        `${name}-model-key`
      );
      await person.call('settings:update', { activeModel: `${added.settings.customProviders[0].id}:fake-model` });
      const tree = await person.call<{ workspaces: { id: string }[] }>('workspaces:list');
      const { createdId } = await person.call<{ createdId: string }>(
        'projects:create',
        tree.workspaces[0].id,
        'App',
        '',
        `https://${GIT_HOST}/${name}/app.git`,
        'code'
      );
      const thread = await person.call<{ id: string }>('threads:create', 'Work', createdId);
      await person.call('threads:setPermission', thread.id, 'auto');
      await person.call('chat:attach');
      chats[name] = { projectId: createdId, threadId: thread.id };
    }

    await Promise.all(
      NAMES.map((name) => say(people[name], chats[name].threadId, `RUN: echo ${name}-was-here >> readme.md; echo done-by-$((6*7))`, 'answer to: RUN'))
    );
    for (const name of NAMES) {
      assert.match(people[name].heard(chats[name].threadId), /done-by-42/, 'the tool ran and its output reached the window');
      assert.ok(vendor.requests.some((request) => request.authorization === `Bearer ${name}-model-key`));
      const file = await people[name].get(`/api/files/download?path=readme.md&threadId=${chats[name].threadId}`);
      assert.equal(file.status, 200, await file.clone().text());
      assert.equal(await file.text(), `the project of ${name}\n${name}-was-here\n`);
    }
  });

  it('shows one person nothing of the other', async () => {
    assert.ok(!JSON.stringify(people.bob.received).includes('alice'), 'bob was told nothing of alice');
    for (const call of [
      ['chat:snapshot', chats.alice.threadId],
      ['threads:load', chats.alice.threadId],
      ['files:read', 'readme.md', chats.alice.threadId],
      ['chat:submit', chats.alice.threadId, 'hello', []]
    ] as const) {
      const [channel, ...args] = call;
      const answer = await people.bob.attempt(channel, ...args);
      assert.ok(!JSON.stringify(answer).includes('alice-was-here'), `${channel}: ${JSON.stringify(answer).slice(0, 200)}`);
    }

    const file = await people.bob.get(`/api/files/download?path=readme.md&threadId=${chats.alice.threadId}`);
    assert.ok(!(await file.text()).includes('alice'));
    assert.ok(!vendor.requests.some((request) => request.authorization === 'Bearer bob-model-key' && JSON.stringify(request.messages).includes('alice')));
  });

  it('stops an idle container and carries on with the work restored in the next one', async () => {
    await stoppedWhenIdle();
    // A new container has a disk of its own: what it has, it was given.
    rmSync(join(dataDir, 'provisioned'), { recursive: true, force: true });

    await say(people.alice, chats.alice.threadId, 'RUN: cat readme.md; git status --short', 'answer to: RUN: cat');
    assert.match(people.alice.heard(chats.alice.threadId), /alice-was-here/);
    assert.match(await snapshotOf(people.alice, chats.alice.threadId), / M readme\.md/);
  });

  it('goes on with a run when the server restarts in the middle of it', async () => {
    const { threadId } = chats.alice;
    await people.alice.call('chat:submit', threadId, 'HOLD while the server restarts', []);
    await server.eventually(() => vendor.held.length > 0, 'the model to be asked', log);
    const before = server.containerProcesses(dataDir);
    await running.stop();
    await start();
    await people.alice.listen();
    await people.alice.call('chat:attach');
    vendor.release();

    await server.eventually(async () => (await snapshotOf(people.alice, threadId)).includes('answer to: HOLD while'), 'the run to end', log);
    assert.deepEqual(server.containerProcesses(dataDir), before, 'the same containers went on');
  });

  it('serves a person through a second server on the same database', async () => {
    const secondPort = await server.freePort();
    const containers = server.containerProcesses(dataDir);
    second = server.startServer({ port: secondPort, hubConfig: hub.file, environment: { ...environment, PENGY_NODE_ID: 'second' } });
    await second.ready();
    await say(people.alice, chats.alice.threadId, 'held by the first server', 'answer to: held by');
    // The window moves; the container stays with the server that started it.
    await people.alice.listen(second.url);
    await people.alice.call('chat:attach');
    await say(people.alice, chats.alice.threadId, 'asked through the second', 'answer to: asked through');
    const file = await people.alice.get(`/api/files/download?path=readme.md&threadId=${chats.alice.threadId}`);
    assert.match(await file.text(), /alice-was-here/);
    assert.deepEqual(server.containerProcesses(dataDir), containers, 'no other container was started');
  });
});
