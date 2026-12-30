// The two sides together with real processes: the built server on PostgreSQL, containers it starts, two people signed in over HTTP and
// WebSocket, a fake model vendor and a fake git host. Needs PENGY_TEST_POSTGRES_CREATE and to listen on 127.0.0.2:443.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as server from '../support/container-server';
import { startVendor } from '../support/fake-vendor';
import { startFakeS3 } from '../support/fake-s3';
import { GIT_HOST, startGitHost, VENDOR_HOST } from '../support/git-host';
import { createOwnDatabase, type OwnDatabase } from '../support/postgres';

const NAMES = ['alice', 'bob'] as const;
/** Where the vendor's real name leads in this test. */
const VENDOR_ADDRESS = '127.0.0.3';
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
  let objectStore: Awaited<ReturnType<typeof startFakeS3>>;
  let vendor: Awaited<ReturnType<typeof startVendor>>;
  let host: NonNullable<Awaited<ReturnType<typeof startGitHost>>>;
  let running: ReturnType<typeof server.startServer>;
  let second: ReturnType<typeof server.startServer> | undefined;
  let openai: Awaited<ReturnType<typeof startVendor>>;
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
    objectStore = await startFakeS3('pengy-test');
    vendor = await startVendor();
    const started = await startGitHost(server.temporary(folder, 'git'));
    assert.ok(started, `${GIT_HOST}:443 cannot be listened on`);
    host = started;
    openai = await startVendor({ key: host.key, certificate: host.certificate, address: VENDOR_ADDRESS });
    const providersFile = join(folder, 'providers.yaml');
    writeFileSync(
      providersFile,
      `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: ${vendor.url}/v1
    headers:
      Authorization: Bearer operator-key-123456
    models:
      - { id: allowed, model: upstream-model, name: Allowed }
`
    );
    port = await server.freePort();
    hub = server.writeHubConfig(folder, `http://127.0.0.1:${port}`, NAMES);
    environment = {
      PATH: process.env.PATH,
      HOME: server.temporary(folder, 'home'),
      NODE_EXTRA_CA_CERTS: host.certificate,
      PENGY_AGENT_IN_CONTAINER: '1',
      PENGY_DATABASE_URL: database.url,
      PENGY_BLOB_URL: `s3://pengy-test/test?endpoint=${encodeURIComponent(objectStore.endpoint)}&region=us-east-1&pathStyle=1`,
      AWS_ACCESS_KEY_ID: 'test',
      AWS_SECRET_ACCESS_KEY: 'test',
      PENGY_DATA_DIR: dataDir,
      PENGY_SECRET_KEY: 'both-sides-secret-key',
      PENGY_SESSION_KEY: 'both-sides-session-key',
      PENGY_PROVISIONER: 'process',
      PENGY_ALLOWED_INTERNAL_HOSTS: `127.0.0.1,${GIT_HOST},${VENDOR_HOST}`,
      PENGY_PROVIDERS_FILE: providersFile,
      PENGY_ALLOW_BYOK: 'true',
      // The test speaks plain HTTP to its own machine.
      PENGY_ALLOW_BYOK_HTTP: 'true',
      NODE_OPTIONS: `--require ${join(server.ROOT, 'tests/support/resolve-hosts.cjs')}`,
      TEST_HOSTS: `${VENDOR_HOST}=${VENDOR_ADDRESS}`,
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
    await objectStore?.close();
    for (const pid of server.containerProcesses(dataDir)) {
      process.kill(pid, 'SIGKILL');
    }

    vendor?.close();
    openai?.close();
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

  it('tells the other windows of a change, and each person what they have stored', async () => {
    const told = () => people.alice.received.filter((event) => event.channel === 'library:changed').length;
    const before = told();
    await people.alice.callElsewhere('workspaces:create', 'From the other window');
    await server.eventually(() => told() > before, 'the first window to hear of it', log);
    const usage = await people.alice.call<{ storage?: { quotaBytes: number } }>('data:usage');
    assert.equal(usage.storage?.quotaBytes, 200 * 1024 * 1024);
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
    const told = await file.text();
    assert.ok(!told.includes('alice'));
    assert.ok(!vendor.requests.some((request) => request.authorization === 'Bearer bob-model-key' && JSON.stringify(request.messages).includes('alice')));
  });

  it('runs a chat on a model lent for its turn and on one the operator provides', async () => {
    const person = people.alice;
    const settings = await person.call<{ activeModel: string; models: { id: string; provider: string }[] }>('settings:get');
    assert.ok(
      settings.models.some((model) => model.provider === 'company' && model.id === 'allowed'),
      JSON.stringify(settings.models)
    );

    const runOn = async (title: string) => {
      const thread = await person.call<{ id: string }>('threads:create', title, null);
      await person.call('chat:attach');

      return thread.id;
    };

    await person.call('settings:update', { activeModel: 'company:allowed' });
    const managed = await runOn('Managed');
    await say(person, managed, 'from the operator');
    const operated = vendor.requests.find((request) => request.authorization === 'Bearer operator-key-123456');
    assert.ok(
      operated,
      `the operator’s service was asked with the operator’s header: ${JSON.stringify(vendor.requests.slice(-3).map((request) => [request.path, request.authorization, JSON.stringify(request.messages).slice(-200)]))} ${await snapshotOf(person, managed)}`
    );

    const lent = await runOn('Lent');
    const lend = { providerId: 'openai', key: 'sk-alice-lent-key-123456', kind: 'apiKey', model: 'desktop-openai:gpt-test' } as const;
    await person.lending(lend, 'chat:submit', lent, 'on my own key', []);
    await server.eventually(() => person.heard(lent).includes('answer to: on my own key'), 'the lent model to answer', log);
    assert.ok(openai.requests.some((request) => request.authorization === `Bearer ${lend.key}`));
    assert.ok(!JSON.stringify(person.received).includes(lend.key), 'the key reaches no window');
    await person.call('settings:update', { activeModel: settings.activeModel });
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

    const isAnswered = () => snapshotOf(people.alice, threadId).then((snapshot) => snapshot.includes('answer to: HOLD while'));
    await server.eventually(isAnswered, 'the run to end', log);
    assert.deepEqual(server.containerProcesses(dataDir), before, 'the same containers went on');
  });

  it('serves a person through a second server on the same database', async () => {
    const secondPort = await server.freePort();
    const containers = server.containerProcesses(dataDir);
    second = server.startServer({
      port: secondPort,
      hubConfig: hub.file,
      environment: { ...environment, PENGY_NODE_ID: 'second', PENGY_DATA_DIR: join(folder, 'second-data') }
    });
    await second.ready();
    await say(people.alice, chats.alice.threadId, 'held by the first server', 'answer to: held by');
    const payload = new Uint8Array([10, 20, 30, 40]);
    const upload = await people.alice.putBlob(payload);
    assert.equal(upload.status, 201);
    const { blobKey } = (await upload.json()) as { blobKey: string };
    // The window moves; the container stays with the server that started it.
    await people.alice.listen(second.url);
    await people.alice.call('chat:attach');
    const downloaded = await people.alice.get(`/api/blobs/${blobKey}`);
    assert.equal(downloaded.status, 200);
    assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), payload);
    await say(people.alice, chats.alice.threadId, 'asked through the second', 'answer to: asked through');
    const file = await people.alice.get(`/api/files/download?path=readme.md&threadId=${chats.alice.threadId}`);
    assert.match(await file.text(), /alice-was-here/);
    assert.deepEqual(server.containerProcesses(dataDir), containers, 'no other container was started');
  });
});
