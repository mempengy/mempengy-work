import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { createLocalWorkspace, routeWorkspace } from '@mempengy/core/workspace';
import { computeUrlOf, dialControl, linkOfSocket, RuntimeRegistry, ComputeRuntime } from '@mempengy/core/workspace/remote';
import { JobManager } from '@mempengy/core/jobs';
import { SandboxManager } from '@mempengy/core/sandbox';
import { SearchService } from '@mempengy/core/search';
import { SnapshotStore } from '@mempengy/core/snapshots';
import { parseComputeArgs } from '../../apps/cli/src/compute';

function startHub(registry: RuntimeRegistry) {
  const server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    const header = request.headers.authorization;
    const runtime = registry.authenticate(header?.startsWith('Bearer ') ? header.slice(7) : undefined);
    if (request.url !== '/api/compute' || !runtime) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();

      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => registry.accept(runtime, linkOfSocket(ws)));
  });

  return new Promise<{ url: string; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => {
          wss.clients.forEach((client) => client.terminate());
          server.close();
        }
      });
    })
  );
}

function makeComputeWorkspace() {
  const sandbox = new SandboxManager();
  const jobs = new JobManager(() => {}, sandbox);
  const workspace = createLocalWorkspace({ sandbox, jobs, search: new SearchService(), snapshots: new SnapshotStore(mkdtempSync(join(tmpdir(), 'snap-'))) });

  return { workspace, jobs };
}

test('a compute runtime dials in with its credential and serves its owner, and only its owner', async () => {
  const registry = new RuntimeRegistry({ connectTimeoutMs: 300 });
  const hub = await startHub(registry);
  const { runtimeId, credential } = registry.issue('alice', 'laptop');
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
  const { runtimeId, credential } = registry.issue('alice', 'laptop');
  try {
    assert.equal(registry.authenticate(`${credential}x`), null);
    assert.equal(registry.authenticate(`pgc_${runtimeId}.`), null);
    assert.equal(registry.authenticate(undefined), null);
    registry.revoke(runtimeId);
    assert.equal(registry.authenticate(credential), null);
  } finally {
    hub.close();
  }
});

test('compute arguments name the server and take the credential from the environment', () => {
  assert.throws(() => parseComputeArgs([], {}), /Missing the server address/);
  assert.throws(() => parseComputeArgs(['--hub', 'https://x.example'], {}), /Missing the runtime credential/);
  assert.throws(() => parseComputeArgs(['--hub', 'nope'], { PENGY_COMPUTE_CREDENTIAL: 'c' }), /not a web address/);
  const parsed = parseComputeArgs(['--hub', 'https://x.example'], { PENGY_COMPUTE_CREDENTIAL: 'c' });
  assert.equal(parsed.credential, 'c');
  assert.equal(computeUrlOf('https://x.example'), 'wss://x.example/api/compute');
});
