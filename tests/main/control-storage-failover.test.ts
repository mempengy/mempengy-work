// Opt-in: two built control-plane processes, PostgreSQL, and a real S3-compatible store.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { storageRegistry } from '@mempengy/core/storage';
import * as server from '../support/container-server';
import { createOwnDatabase } from '../support/postgres';

const isConfigured = Boolean(process.env.PENGY_TEST_POSTGRES_CREATE && process.env.PENGY_TEST_S3);

test(
  'control planes share committed data across replacement with fresh directories',
  { skip: !isConfigured && 'PostgreSQL and S3 test services are required', timeout: 180_000 },
  async () => {
    const folder = mkdtempSync(join(tmpdir(), 'pengy-control-failover-'));
    const database = (await createOwnDatabase())!;
    const firstPort = await server.freePort();
    const secondPort = await server.freePort();
    const hub = server.writeHubConfig(folder, `http://127.0.0.1:${firstPort}`, ['alice', 'bob']);
    const blobUrl = new URL(process.env.PENGY_TEST_S3!);
    blobUrl.pathname = `${blobUrl.pathname.replace(/\/$/, '')}/test-${randomUUID()}`;
    const environment = {
      ...process.env,
      ...hub.environment,
      PENGY_DATABASE_URL: database.url,
      PENGY_BLOB_URL: blobUrl.toString(),
      PENGY_SECRET_KEY: 'test-control-encryption-key',
      PENGY_SESSION_KEY: 'test-control-session-key',
      PENGY_PROVISIONER: 'process'
    };
    let first: ReturnType<typeof server.startServer> | undefined;
    let second: ReturnType<typeof server.startServer> | undefined;
    let alice: server.Person | undefined;
    let bob: server.Person | undefined;
    const start = async (port: number, name: string) => {
      const running = server.startServer({
        port,
        hubConfig: hub.file,
        environment: { ...environment, PENGY_DATA_DIR: join(folder, name), PENGY_NODE_ID: name }
      });
      await running.ready();

      return running;
    };

    try {
      await server.buildServer();

      first = await start(firstPort, 'first');
      second = await start(secondPort, 'second');
      alice = await server.signIn(first.url, 'alice', hub.tokens.alice);
      bob = await server.signIn(second.url, 'bob', hub.tokens.bob);
      const upload = await alice.putBlob(new Uint8Array([11, 22, 33, 44]));
      assert.equal(upload.status, 201);
      const { blobKey } = (await upload.json()) as { blobKey: string };
      const thread = await alice.call<{ id: string }>('threads:create', 'Survives replacement', null);
      assert.ok(thread.id);
      const denied = await bob.get(`/api/blobs/${blobKey}`);
      assert.equal(denied.status, 404);
      await alice.listen(second.url);
      const otherResponse = await alice.get(`/api/blobs/${blobKey}`);
      assert.deepEqual(new Uint8Array(await otherResponse.arrayBuffer()), new Uint8Array([11, 22, 33, 44]));
      await first.stop();
      first = undefined;
      await second.stop();
      second = undefined;
      first = await start(firstPort, 'replacement');
      await alice.listen(first.url);
      const replacementResponse = await alice.get(`/api/blobs/${blobKey}`);
      assert.deepEqual(new Uint8Array(await replacementResponse.arrayBuffer()), new Uint8Array([11, 22, 33, 44]));
      const snapshot = await alice.call('chat:snapshot', thread.id);
      assert.ok(snapshot);
    } finally {
      alice?.close();
      bob?.close();
      await first?.stop();
      await second?.stop();
      const blobs = await storageRegistry.openBlobStore(blobUrl.toString());
      await blobs.clear();
      await database.drop();
      rmSync(folder, { recursive: true, force: true });
    }
  }
);
