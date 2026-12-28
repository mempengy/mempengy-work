// Two real server processes on one Postgres: what one does shows on the other. Needs a disposable database (PENGY_TEST_POSTGRES).
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import WebSocket from 'ws';
import { storageRegistry } from '@mempengy/core/storage';
import { startComputeRole } from '@mempengy/core/workspace/remote';
import type { EventFrame, RpcResponse } from '@mempengy/shared/transport';
import { databaseFor } from '../support/postgres';

const postgres = databaseFor('replicas');
const token = 'replicas-token';

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

interface Replica {
  url: string;
  stop: () => Promise<void>;
}

/** The data folder is shared, as one volume is by the pods of a deployment; each process still has its own name. */
async function startReplica(label: string, dataDir: string): Promise<Replica> {
  const port = await freePort();
  const output: string[] = [];
  const child: ChildProcess = spawn(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/index.ts', '--port', String(port), '--data-dir', dataDir, '--token', token],
    {
      env: {
        ...process.env,
        PENGY_DATABASE_URL: postgres,
        PENGY_BLOB_URL: `file:${join(dataDir, 'blobs')}`,
        PENGY_SECRET_KEY: 'replicas-secret',
        PENGY_NODE_ID: `replica-${label}`
      },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  child.stdout?.on('data', (chunk) => output.push(String(chunk)));
  child.stderr?.on('data', (chunk) => output.push(String(chunk)));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) {
      throw new Error(`The server ${label} stopped: ${output.join('')}`);
    }

    try {
      const ready = await fetch(`${url}/readyz`);
      if (ready.ok) {
        return {
          url,
          stop: async () => {
            child.kill('SIGTERM');
            await new Promise((resolve) => child.once('exit', resolve));
          }
        };
      }
    } catch {
      // Not listening yet.
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  child.kill('SIGKILL');
  throw new Error(`The server ${label} did not become ready: ${output.join('')}`);
}

const waitUntilConnected = async (replica: Replica) => {
  for (let i = 0; i < 40; i++) {
    const [listed] = await call<{ isConnected: boolean }[]>(replica, 'compute:list');
    if (listed?.isConnected) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }
};

const call = async <Result>(replica: Replica, channel: string, args: unknown[] = [], clientId = 'caller'): Promise<Result> => {
  const response = await fetch(`${replica.url}/api/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-pengy-client-id': clientId },
    body: JSON.stringify({ channel, args })
  });
  const body = (await response.json()) as RpcResponse;
  assert.equal(body.ok, true, `RPC ${channel} failed: ${body.ok ? '' : body.error}`);

  return body.result as Result;
};

test('a change made through one server process shows on the other', { skip: !postgres, timeout: 120_000 }, async () => {
  await storageRegistry.clearDatabase(postgres!);
  const dataDir = mkdtempSync(join(tmpdir(), 'pengy-replicas-'));
  const first = await startReplica('a', dataDir);
  const second = await startReplica('b', dataDir);
  try {
    // A window connected to the second server hears what the first one does.
    const events: EventFrame[] = [];
    const socket = new WebSocket(`${second.url.replace(/^http:/, 'ws:')}/api/events?token=${token}&clientId=observer`);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    socket.on('message', (raw) => events.push(JSON.parse(String(raw)) as EventFrame));

    // Listening on the database starts in the background: act until the other side hears.
    for (let i = 0; i < 40 && !events.some((event) => event.channel === 'library:changed'); i++) {
      await call(first, 'workspaces:create', [`Shared ${i}`]);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    assert.ok(
      events.some((event) => event.channel === 'library:changed'),
      `the second server heard nothing: ${JSON.stringify(events)}`
    );

    // And the data is one: the second server lists what the first made.
    const tree = await call<{ workspaces: { name: string }[] }>(second, 'workspaces:create', ['From the second']);
    assert.ok(tree.workspaces.some((workspace) => workspace.name === 'Shared 0'));
    assert.ok(tree.workspaces.some((workspace) => workspace.name === 'From the second'));

    // A setting kept in files is read again: the second server has read it once, the first changes it, and the second shows the new text.
    const before = await call<{ instructions: string }>(second, 'settings:get');
    assert.notEqual(before.instructions, 'Answer in French.');
    await call(first, 'instructions:setGlobal', ['Answer in French.']);
    let after = before;
    for (let i = 0; i < 40 && after.instructions !== 'Answer in French.'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      after = await call<{ instructions: string }>(second, 'settings:get');
    }

    assert.equal(after.instructions, 'Answer in French.');

    // A computer joins the first server. The second has no connection to it, yet its window can still list and read the computer's files.
    const { joinToken } = await call<{ joinToken: string }>(second, 'compute:join', ['laptop']);
    const computer = await startComputeRole({ hubUrl: first.url, dataDir: join(dataDir, 'computer'), joinToken });
    try {
      await waitUntilConnected(second);

      const chat = await call<{ id: string }>(first, 'threads:create', ['Files']);
      const viaFirst = await call<unknown>(first, 'files:tree', [chat.id]);
      const viaSecond = await call<unknown>(second, 'files:tree', [chat.id]);
      assert.deepEqual(viaSecond, viaFirst, 'the second server answers as the first, which holds the connection');
    } finally {
      computer.stop();
    }

    socket.close();
  } finally {
    await first.stop();
    await second.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
