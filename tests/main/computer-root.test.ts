import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDatabaseRuntimeStore } from '@mempengy/core/compute-store';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { storageRegistry } from '@mempengy/core/storage';
import { createComputeRuntime, createLinkPair, RuntimeRegistry, startCompute } from '@mempengy/core/workspace/remote';
import { STARTED_LABEL } from '@mempengy/core/workspace/remote/registry';

const waitFor = async (isDone: () => boolean, ms = 3000) => {
  for (let waited = 0; !isDone() && waited < ms; waited += 20) {
    await sleep(20);
  }

  assert.ok(isDone(), 'timed out');
};

/** Joins a computer to the registry in this process, saying where its projects live (or not). */
async function connect(registry: RuntimeRegistry, who: { ownerId: string; workspaceId: string; label: string }, workspaceRoot?: string) {
  const { ownerId, workspaceId, label } = who;
  const issued = await registry.issue(ownerId, label, workspaceId);
  const record = (await registry.authenticate(issued.credential))!;
  const compute = createComputeRuntime({ dataDir: mkdtempSync(join(tmpdir(), 'root-')), runtimeId: issued.runtimeId, workspaceRoot });
  const [near, far] = createLinkPair();
  registry.accept(record, near);
  compute.runtime.attach(far);
  await waitFor(() => registry.runtimeFor(ownerId, workspaceId)?.runtimeId === issued.runtimeId && !!registry.runtimeFor(ownerId, workspaceId)?.isConnected);

  return { ...issued, far, dataDir: '' };
}

describe('where a computer keeps projects', () => {
  let db: AppDb;
  before(async () => {
    db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  });
  after(() => db.destroy());

  it('is told to the server when the computer connects, is kept while it is away, and is known after a restart', async () => {
    const registry = new RuntimeRegistry({ graceMs: 50 }, createDatabaseRuntimeStore(db));
    const computer = await connect(registry, { ownerId: 'alice', workspaceId: '', label: 'laptop' }, '/srv/projects');

    assert.equal(registry.runtimeFor('alice')?.workspaceRoot, '/srv/projects');
    assert.equal(registry.workspaceRootFor('alice'), '/srv/projects');
    assert.equal(registry.workspaceRootFor('bob'), undefined, 'someone with no computer has none');

    computer.far.close();
    await waitFor(() => registry.runtimeFor('alice')?.isConnected === false);
    assert.equal(registry.workspaceRootFor('alice'), '/srv/projects', 'the folder stays where it was while the computer is away');

    const restarted = new RuntimeRegistry({}, createDatabaseRuntimeStore(db));
    await restarted.load();
    assert.equal(restarted.workspaceRootFor('alice'), '/srv/projects', 'another server, or this one after a restart, reads it from the database');
    registry.revokeAll();
  });

  it('is the computer’s own data folder when it says nothing, and PENGY_WORKSPACE_ROOT when that is set', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'default-root-'));
    const before = process.env['PENGY_WORKSPACE_ROOT'];
    try {
      delete process.env['PENGY_WORKSPACE_ROOT'];
      const registry = new RuntimeRegistry();
      const issued = await registry.issue('carol', 'default');
      const record = (await registry.authenticate(issued.credential))!;
      const [near, far] = createLinkPair();
      registry.accept(record, near);
      createComputeRuntime({ dataDir, runtimeId: issued.runtimeId }).runtime.attach(far);
      await waitFor(() => !!registry.runtimeFor('carol')?.isConnected);
      assert.equal(registry.workspaceRootFor('carol'), join(dataDir, 'workspace'));
      registry.revokeAll();

      process.env['PENGY_WORKSPACE_ROOT'] = '/from/environment';
      const second = new RuntimeRegistry();
      const again = await second.issue('dave', 'env');
      const [secondNear, secondFar] = createLinkPair();
      second.accept((await second.authenticate(again.credential))!, secondNear);
      createComputeRuntime({ dataDir, runtimeId: again.runtimeId }).runtime.attach(secondFar);
      await waitFor(() => !!second.runtimeFor('dave')?.isConnected);
      assert.equal(second.workspaceRootFor('dave'), '/from/environment');
      second.revokeAll();
    } finally {
      if (before === undefined) {
        delete process.env['PENGY_WORKSPACE_ROOT'];
      } else {
        process.env['PENGY_WORKSPACE_ROOT'] = before;
      }
    }
  });

  it('prefers the computer of the workspace over one for all workspaces, and a connected one over one that is away', async () => {
    const registry = new RuntimeRegistry({ graceMs: 50 });
    const all = await connect(registry, { ownerId: 'erin', workspaceId: '', label: 'all' }, '/all');
    await connect(registry, { ownerId: 'erin', workspaceId: 'w1', label: 'bound' }, '/bound');

    assert.equal(registry.workspaceRootFor('erin', 'w1'), '/bound');
    assert.equal(registry.workspaceRootFor('erin', 'w2'), '/all');

    all.far.close();
    await waitFor(() => registry.list('erin').some((runtime) => runtime.label === 'all' && !runtime.isConnected));
    assert.equal(registry.workspaceRootFor('erin', 'w2'), '/all', 'a computer that is away still says where its folder is');
    registry.revokeAll();
  });

  it('says whether the computer that serves a person is one the server started or one they joined', async () => {
    const registry = new RuntimeRegistry();
    assert.equal(registry.isStartedFor('gus'), false, 'no computer at all');
    await connect(registry, { ownerId: 'gus', workspaceId: 'w1', label: STARTED_LABEL });
    await connect(registry, { ownerId: 'hal', workspaceId: '', label: 'laptop' });
    await connect(registry, { ownerId: 'ida', workspaceId: '', label: 'laptop' });
    await connect(registry, { ownerId: 'ida', workspaceId: 'w2', label: STARTED_LABEL });

    assert.equal(registry.isStartedFor('gus', 'w1'), true);
    assert.equal(registry.isStartedFor('gus', 'w2'), false, 'not the workspace it was started for');
    assert.equal(registry.isStartedFor('hal', 'w1'), false, 'one a person joined is theirs, and keeps its files');
    assert.equal(registry.isStartedFor('ida', 'w2'), true, 'the one bound to the workspace serves it');
    assert.equal(registry.isStartedFor('ida', 'w3'), false, 'the person’s own serves the rest');
    registry.revokeAll();
  });

  it('is nothing for a computer that has not said, such as an older one', async () => {
    const registry = new RuntimeRegistry();
    await registry.issue('frank', 'never connected');
    assert.equal(registry.workspaceRootFor('frank'), undefined);
  });
});

describe('a computer the server started', () => {
  it('is forgotten when it stays away, so the next call starts a new one, and not when it comes back in time', async () => {
    const registry = new RuntimeRegistry({ graceMs: 20 });
    registry.startedGraceMs = 250;
    const gone = await connect(registry, { ownerId: 'gina', workspaceId: 'w1', label: STARTED_LABEL });
    const kept = await connect(registry, { ownerId: 'hank', workspaceId: 'w1', label: STARTED_LABEL });
    const own = await connect(registry, { ownerId: 'ivy', workspaceId: 'w1', label: 'my laptop' });

    gone.far.close();
    kept.far.close();
    own.far.close();
    await waitFor(() => registry.list('gina').every((runtime) => !runtime.isConnected));

    // Hank's comes back before the grace is over.
    const record = (await registry.authenticate(kept.credential))!;
    const compute = createComputeRuntime({ dataDir: mkdtempSync(join(tmpdir(), 'back-')), runtimeId: kept.runtimeId });
    const [near, far] = createLinkPair();
    registry.accept(record, near);
    compute.runtime.attach(far);

    await waitFor(() => registry.list('gina').length === 0);
    assert.equal(registry.runtimeFor('gina', 'w1'), undefined, 'the quota and the routing both forget it');
    assert.equal(registry.list('hank').length, 1, 'one that came back stays');
    assert.equal(registry.list('ivy').length, 1, 'a computer a person joined is never forgotten for being away');
    registry.revokeAll();
  });
});

describe('a computer that stops when idle', () => {
  it('stops after the idle time, tells whoever asked, and not after it has been stopped itself', async () => {
    let stops = 0;
    const idle = startCompute({
      hubUrl: 'http://127.0.0.1:9',
      dataDir: mkdtempSync(join(tmpdir(), 'idle-')),
      credential: 'pgc_x',
      idleExitMs: 150,
      onIdle: () => void stops++
    });
    await waitFor(() => stops === 1, 5000);
    idle.stop();

    let stoppedFirst = 0;
    const quiet = startCompute({
      hubUrl: 'http://127.0.0.1:9',
      dataDir: mkdtempSync(join(tmpdir(), 'idle-')),
      credential: 'pgc_x',
      idleExitMs: 150,
      onIdle: () => void stoppedFirst++
    });
    quiet.stop();
    await sleep(500);
    assert.equal(stoppedFirst, 0);
    assert.equal(stops, 1, 'it asked once');
  });

  it('never stops when no idle time is given', async () => {
    let stops = 0;
    const running = startCompute({
      hubUrl: 'http://127.0.0.1:9',
      dataDir: mkdtempSync(join(tmpdir(), 'idle-')),
      credential: 'pgc_x',
      onIdle: () => void stops++
    });
    await sleep(400);
    running.stop();
    assert.equal(stops, 0);
  });
});
