import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createLocalWorkspace, routeWorkspace } from '@mempengy/core/workspace';
import { computeUrlOf, dialControl, RuntimeRegistry, ComputeRuntime } from '@mempengy/core/workspace/remote';
import { JobManager } from '@mempengy/core/jobs';
import { SandboxManager } from '@mempengy/core/sandbox';
import { SearchService } from '@mempengy/core/search';
import { SnapshotStore } from '@mempengy/core/snapshots';
import { startHub } from '../support/compute-hub';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { startHttpServer } from '@mempengy/server/http-server';
import { parseComputeArgs } from '../../apps/cli/src/compute';

function makeComputeWorkspace() {
  const sandbox = new SandboxManager();
  const jobs = new JobManager(() => {}, sandbox);
  const workspace = createLocalWorkspace({ sandbox, jobs, search: new SearchService(), snapshots: new SnapshotStore(mkdtempSync(join(tmpdir(), 'snap-'))) });

  return { workspace, jobs };
}

test('a broken frame from a runtime closes its connection and nothing else', async () => {
  const registry = new RuntimeRegistry({ connectTimeoutMs: 300 });
  const hub = await startHub(registry);
  const { credential } = await registry.issue('alice', 'laptop');
  const socket = new WebSocket(computeUrlOf(hub.url), { headers: { authorization: `Bearer ${credential}` } });
  try {
    const [upgrade] = (await once(socket, 'upgrade')) as [IncomingMessage];
    // Text that is not UTF-8.
    upgrade.socket.write(Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0xff, 0xff]));
    const [code] = (await once(socket, 'close')) as [number];
    assert.equal(code, 1007);
    assert.equal(registry.list('alice')[0].isConnected, false);
  } finally {
    await hub.close();
  }
});

test('a compute runtime dials in with its credential and serves its owner, and only its owner', async () => {
  const registry = new RuntimeRegistry({ connectTimeoutMs: 300 });
  const hub = await startHub(registry);
  const { runtimeId, credential } = await registry.issue('alice', 'laptop');
  const compute = makeComputeWorkspace();
  const folder = mkdtempSync(join(tmpdir(), 'compute-folder-'));
  writeFileSync(join(folder, 'hello.txt'), 'from the laptop');
  const runtime = new ComputeRuntime(compute.workspace, { runtimeId });
  const dial = dialControl(runtime, { url: computeUrlOf(hub.url), credential });
  try {
    for (let i = 0; i < 50 && !registry.list('alice')[0].isConnected; i++) {
      await sleep(50);
    }

    assert.equal(registry.list('alice')[0].isConnected, true);
    const local = makeComputeWorkspace();
    let owner = 'alice';
    const routed = routeWorkspace(local.workspace, () => registry.runtimeFor(owner)?.workspace);

    // Alice's calls are served by her runtime; Bob has none and is served by the server's own machine.
    const served: string[] = [];
    const tag = (label: string, workspace: ReturnType<typeof createLocalWorkspace>) => {
      const original = workspace.files;
      workspace.files = (scope) => {
        served.push(label);

        return original(scope);
      };
    };

    tag('laptop', compute.workspace);
    tag('server', local.workspace);
    assert.match(JSON.stringify(await routed.files({ workspace: folder }).read('/hello.txt')), /from the laptop/);
    owner = 'bob';
    await routed.files({ workspace: folder }).read('/hello.txt');
    assert.deepEqual(served, ['laptop', 'server']);
    local.jobs.killAll();
  } finally {
    dial.stop();
    runtime.stop();
    compute.jobs.killAll();
    hub.close();
  }
});

test('a wrong or revoked credential is turned away at the door', async () => {
  const registry = new RuntimeRegistry();
  const hub = await startHub(registry);
  const { runtimeId, credential } = await registry.issue('alice', 'laptop');
  try {
    assert.equal(await registry.authenticate(`${credential}x`), null);
    assert.equal(await registry.authenticate(`pgc_${runtimeId}.`), null);
    assert.equal(await registry.authenticate(undefined), null);
    assert.equal(await registry.revoke(runtimeId, 'mallory'), false, 'another owner cannot revoke it');
    assert.ok(await registry.authenticate(credential));
    assert.equal(await registry.revoke(runtimeId, 'alice'), true);
    assert.equal(await registry.authenticate(credential), null);
  } finally {
    hub.close();
  }
});

test('compute arguments name the server and take the credential from the environment', () => {
  assert.throws(() => parseComputeArgs([], {}), /Missing the server address/);
  assert.throws(() => parseComputeArgs(['--hub', 'nope'], { PENGY_COMPUTE_CREDENTIAL: 'c' }), /not a web address/);
  const parsed = parseComputeArgs(['--hub', 'https://x.example'], { PENGY_COMPUTE_CREDENTIAL: 'c' });
  assert.equal(parsed.credential, 'c');
  assert.equal(computeUrlOf('https://x.example'), 'wss://x.example/api/compute');
});

test('the server accepts a runtime on /api/compute with its own credential, and the master token does not open that door', async () => {
  const registry = new RuntimeRegistry();
  const server = await startHttpServer({
    token: 'master',
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    events: new EventHub(),
    handlers: {},
    compute: registry
  });
  const { runtimeId, credential } = await registry.issue('alice', 'laptop');
  const compute = makeComputeWorkspace();
  const runtime = new ComputeRuntime(compute.workspace, { runtimeId });
  let refusedWith = '';
  const turnedAway = dialControl(new ComputeRuntime(compute.workspace, { runtimeId }), {
    url: computeUrlOf(server.url),
    credential: 'master',
    onStatus: (status) => void (refusedWith += `${status};`)
  });
  const dial = dialControl(runtime, { url: computeUrlOf(server.url), credential });
  try {
    for (let i = 0; i < 60 && !registry.list('alice')[0].isConnected; i++) {
      await sleep(50);
    }

    assert.equal(registry.list('alice')[0].isConnected, true);
    assert.ok(!refusedWith.split(';').includes('connected'), 'the master token never got in');
    assert.equal(registry.runtimeFor('alice')?.isConnected, true);
  } finally {
    turnedAway.stop();
    dial.stop();
    runtime.stop();
    compute.jobs.killAll();
    registry.revokeAll();
    await server.close();
  }
});
