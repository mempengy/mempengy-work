import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openServerStorage } from '@mempengy/core/container/control/server-storage';
import { ContainerHub } from '@mempengy/core/container/control/hub';
import { ContainerLeases } from '@mempengy/core/container/control/leases';
import type { ComputeProvisioner, ProvisionStart } from '@mempengy/core/provisioning/types';
import { remoteBlobProblem } from '@mempengy/server/blob-config';
import { readSettings, startContextForOwner } from '@mempengy/server/container-control';
import { parseHubConfig } from '@mempengy/server/hub/config';
import { runAsUser } from '@mempengy/server/identity';
import { parseAllowedPorts } from '@mempengy/server/outgoing-proxy';
import { deriveSessionKey, SecretBox } from '@mempengy/server/hub/secret-box';
import { resolveDeployment } from '@mempengy/server/roles';
import { DatabaseLoginStateStore, DatabaseSharedCache } from '@mempengy/server/state/shared';
import { createTestDb, migrateDatabase, wrapTestDb } from '../support/db-fixture';

function openStateDb() {
  const raw = createTestDb();
  migrateDatabase(raw);

  return wrapTestDb(raw);
}

test('DatabaseLoginStateStore shares redirect attempts across replicas and consumes each once', async () => {
  const appDb = openStateDb();
  const replicaA = new DatabaseLoginStateStore(appDb);
  const replicaB = new DatabaseLoginStateStore(appDb);
  const attempt = { authenticatorId: 'oidc', state: { nonce: 'n1' }, expiresAt: Date.now() + 60_000, returnTo: '/app' };

  await replicaA.put('hash-1', attempt);
  assert.deepEqual(await replicaB.take('hash-1'), attempt);
  assert.equal(await replicaA.take('hash-1'), undefined);
});

test('DatabaseSharedCache scopes keys by prefix, expires stale entries, and supports delete', async () => {
  const appDb = openStateDb();
  const cacheA = new DatabaseSharedCache(appDb, 'auth:saml-a');
  const cacheB = new DatabaseSharedCache(appDb, 'auth:saml-b');

  await cacheA.set('req-1', 'val-a', 60_000);
  await cacheB.set('req-1', 'val-b', 60_000);
  assert.equal(await cacheA.get('req-1'), 'val-a');
  assert.equal(await cacheB.get('req-1'), 'val-b');
  assert.equal(await cacheA.delete('req-1'), 'val-a');
  assert.equal(await cacheA.get('req-1'), null);
  assert.equal(await cacheB.get('req-1'), 'val-b');

  await cacheA.set('expired', 'gone', 0);
  assert.equal(await cacheA.get('expired'), null);
});

test('single-replica server accepts SQLite and local file:// blobs while multi-replica requires Postgres and S3', () => {
  const deployment = resolveDeployment({ preset: 'docker' });

  assert.equal(remoteBlobProblem(undefined, { isMultiReplica: false }), null);
  assert.equal(remoteBlobProblem('file:///var/lib/pengy/blobs', { isMultiReplica: false }), null);
  assert.equal(remoteBlobProblem('s3://bucket/prefix', { isMultiReplica: false }), null);
  assert.match(remoteBlobProblem(undefined, { isMultiReplica: true }) ?? '', /s3:\/\//);
  assert.match(remoteBlobProblem('file:///tmp/blobs', { isMultiReplica: true }) ?? '', /s3:\/\//);

  const single = readSettings({ deployment, hubConfig: undefined }, { PENGY_SECRET_KEY: 'secret', PENGY_PROVISIONER: 'process' });
  assert.equal(single.databaseUrl, undefined);
  assert.equal(single.isMultiReplica, false);

  assert.throws(
    () =>
      readSettings({ deployment, hubConfig: undefined }, { PENGY_SECRET_KEY: 'secret', PENGY_PROVISIONER: 'docker', PENGY_PEER_URL: 'http://replica-1:47800' }),
    /PostgreSQL/
  );
});

test('openServerStorage opens local SQLite and local control bus when no Postgres URL is given', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pengy-sqlite-server-'));
  try {
    const storage = await openServerStorage({
      dataDir: directory,
      databaseUrl: undefined,
      features: [],
      blobUrl: undefined,
      limits: {},
      nodeId: 'solo-node'
    });
    assert.equal(storage.nodeId, 'solo-node');
    assert.equal(storage.cluster, undefined);
    const received: string[] = [];
    const unsubscribe = storage.bus.windowEvents.subscribe((text) => received.push(text));
    storage.bus.windowEvents.publish('hello');
    assert.deepEqual(received, ['hello']);
    unsubscribe();
    await storage.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('startContextForOwner resolves enterprise identity, group-filtered locations, workspaceRoot, and profile', () => {
  const hubConfig = parseHubConfig(
    `version: 1
publicUrl: https://hub.example.com
authenticators:
  oidc:
    module: '@mempengy/authenticator-token'
    options: { token: { env: PATH } }
    attributes:
      username: { claim: preferred_username, type: string }
      uid: { claim: uid, type: integer }
locations:
  - id: home
    name: Home
    path: /homes/{identity.username}
    access: read-write
  - id: eng
    name: Engineering
    path: /shared/eng
    access: read-only
    visibleTo: [group:engineering]
compute:
  provisioner: kubernetes
  workspaceRoot: /homes/{identity.username}/work
  profiles:
    - { id: gpu, label: GPU, memoryMb: 8192, cpus: 4 }
`,
    '/tmp'
  );

  const context = runAsUser(
    {
      issuer: 'oidc',
      id: 'oidc:alice',
      sessionGeneration: 's1',
      groups: ['engineering'],
      attributes: { username: 'alice', uid: 1001 },
      claims: {}
    },
    () => startContextForOwner('oidc:alice', hubConfig, hubConfig.compute)
  );

  assert.deepEqual(context.identity, { groups: ['engineering'], attributes: { username: 'alice', uid: 1001 } });
  assert.deepEqual(context.locations, [
    { id: 'home', name: 'Home', path: '/homes/alice', access: 'read-write' },
    { id: 'eng', name: 'Engineering', path: '/shared/eng', access: 'read-only' }
  ]);
  assert.equal(context.workspaceRoot, '/homes/alice/work');
  assert.equal(context.profile, 'gpu');
  assert.equal(context.username, 'alice');
});

test('ContainerHub passes startContextOf fields to provisioner.start on SQLite storage', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pengy-hub-context-'));
  const storage = await openServerStorage({
    dataDir: directory,
    databaseUrl: undefined,
    features: [],
    blobUrl: undefined,
    limits: {},
    nodeId: 'solo-node'
  });
  try {
    const leases = new ContainerLeases(storage.appDb, { orphanExitMs: 60_000, recover: async () => undefined });
    const started: ProvisionStart[] = [];
    const provisioner: ComputeProvisioner = {
      id: 'fake',
      profiles: () => [{ id: 'gpu', label: 'GPU' }],
      async start(request) {
        started.push(request);
        throw new Error('stop-after-capture');
      },
      stopAll() {}
    };
    const hub = new ContainerHub({
      leases,
      server: { serverId: 's1', serverUrl: 'http://hub:47800' },
      provisioner,
      sendToWindows: () => undefined,
      startContextOf: () => ({
        identity: { groups: ['eng'], attributes: { username: 'alice', uid: 1001 } },
        locations: [{ id: 'home', name: 'Home', path: '/homes/alice', access: 'read-write' }],
        workspaceRoot: '/homes/alice/work',
        profile: 'gpu',
        username: 'alice'
      })
    });

    await assert.rejects(() => hub.call({ ownerId: 'oidc:alice', senderId: 'w1', channel: 'threads:list', args: [] }), /stop-after-capture/);
    assert.equal(started.length, 1);
    assert.deepEqual(started[0].identity, { groups: ['eng'], attributes: { username: 'alice', uid: 1001 } });
    assert.deepEqual(started[0].locations, [{ id: 'home', name: 'Home', path: '/homes/alice', access: 'read-write' }]);
    assert.equal(started[0].workspaceRoot, '/homes/alice/work');
    assert.equal(started[0].profile, 'gpu');
    assert.equal(started[0].username, 'alice');
  } finally {
    await storage.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('parseAllowedPorts supports custom enterprise ports and falls back safely', () => {
  assert.deepEqual(parseAllowedPorts(undefined, [443]), [443]);
  assert.deepEqual(parseAllowedPorts('443, 8443, 8080, 443', [443]), [443, 8443, 8080]);
  assert.deepEqual(parseAllowedPorts('invalid,0,99999', [443]), [443]);
});

test('deriveSessionKey produces deterministic 32-byte keys usable across replicas', () => {
  const first = deriveSessionKey('shared-secret-key');
  const second = deriveSessionKey('shared-secret-key');
  const other = deriveSessionKey('different-secret-key');
  assert.equal(first.length, 32);
  assert.deepEqual(first, second);
  assert.notDeepEqual(first, other);

  const sealed = new SecretBox(first).seal({ token: 'abc' });
  assert.deepEqual(new SecretBox(second).open(sealed), { token: 'abc' });
});
