import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderTemplate, silentLogger } from '@mempengy/hub-sdk/context';
import { ProvisionError } from '@mempengy/hub-sdk/errors';
import type { Provisioner, RuntimeHandle, SpawnRequest } from '@mempengy/hub-sdk/provisioner';
import { ProvisionRefused } from '@mempengy/core/provisioning/types';
import { parseHubConfig } from '@mempengy/server/hub/config';
import { adaptModuleProvisioner } from '@mempengy/server/provisioner-adapter';
import { loadProvisioner, provisionerSettings } from '@mempengy/server/provisioners';
import { runChecks } from '../../apps/server/src/doctor';
import { resolveDeployment } from '../../apps/server/src/roles';

const BASE = `version: 1
authenticators:
  alice:
    module: '@mempengy/authenticator-token'
    options: { token: { env: PATH } }
`;

function fakeSdkProvisioner(options?: { failWith?: ProvisionError }) {
  const spawned: SpawnRequest[] = [];
  const stopped: RuntimeHandle[] = [];
  const active = new Map<string, RuntimeHandle>();

  const module: Provisioner = {
    apiVersion: 1,
    serves: () => ({ mount: true, stage: false, scoped: true, enforcesReadOnly: true }),
    async spawn(request) {
      if (options?.failWith) {
        throw options.failWith;
      }

      spawned.push(request);
      const handle: RuntimeHandle = { runtimeId: request.runtimeId, providerId: `prov-${request.runtimeId}` };
      active.set(request.runtimeId, handle);

      return handle;
    },
    async status(handle) {
      return active.has(handle.runtimeId) ? 'running' : 'stopped';
    },
    async stop(handle) {
      active.delete(handle.runtimeId);
      stopped.push(handle);
    },
    async list() {
      return [...active.values()];
    }
  };

  return { module, spawned, stopped };
}

test('hub-sdk renderTemplate supports {workspaceId} alongside {projectId} and {identity.*}', () => {
  assert.equal(
    renderTemplate('/homes/{identity.username}/ws/{workspaceId}/{projectId}', {
      identity: { username: 'alice' },
      workspaceId: 'w-1',
      projectId: 'p-2'
    }),
    '/homes/alice/ws/w-1/p-2'
  );
});

test('parseHubConfig accepts compute.provisioner=module with module specifier and rejects missing module', () => {
  const parsed = parseHubConfig(
    `${BASE}compute: { provisioner: module, module: '@acme/provisioner-nomad', hubUrl: 'http://hub:47800', options: { datacenter: dc1 } }\n`,
    '/tmp'
  );
  assert.equal(parsed.compute.provisioner, 'module');
  assert.equal(parsed.compute.module, '@acme/provisioner-nomad');
  assert.deepEqual(parsed.compute.options, { datacenter: 'dc1' });

  assert.throws(() => parseHubConfig(`${BASE}compute: { provisioner: module }\n`, '/tmp'), /compute\.module/);
});

test('adaptModuleProvisioner translates start, release, stopAll, serves, and ProvisionError', async () => {
  const { module, spawned, stopped } = fakeSdkProvisioner();
  const adapted = adaptModuleProvisioner('nomad', module, { profiles: [{ id: 'gpu', label: 'GPU' }] });

  assert.deepEqual(adapted.profiles(), [{ id: 'gpu', label: 'GPU' }]);
  assert.equal((await adapted.serves?.({ id: 'home', name: 'Home', path: '/home', access: 'read-write', visibleTo: [], delivery: ['mount'] }))?.mount, true);

  const asyncDenied = adaptModuleProvisioner('async-nomad', {
    ...module,
    serves: async () => ({ mount: false, stage: false, scoped: false, enforcesReadOnly: false, reason: 'no nfs' })
  });
  const asyncService = await asyncDenied.serves?.({ id: 'home', name: 'Home', path: '/home', access: 'read-write', visibleTo: [], delivery: ['mount'] });
  assert.equal(asyncService?.mount, false);
  assert.equal(asyncService?.reason, 'no nfs');

  await adapted.start({
    role: 'agent',
    containerId: 'c-1',
    ownerId: 'oidc:alice',
    workspaceId: 'ws-1',
    label: 'Container',
    hubUrl: 'http://hub:47800',
    joinToken: 'tok-1',
    workspaceRoot: '/homes/alice/work',
    username: 'alice',
    profile: 'gpu',
    identity: { groups: ['eng'], attributes: { username: 'alice', uid: 1001 } },
    locations: [{ id: 'home', name: 'Home', path: '/homes/alice', access: 'read-write' }]
  });

  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].runtimeId, 'c-1');
  assert.deepEqual(spawned[0].user, { id: 'oidc:alice', name: 'alice', groups: ['eng'], attributes: { username: 'alice', uid: 1001 } });
  assert.equal(spawned[0].workspace.path, '/homes/alice/work');
  assert.equal(spawned[0].env.PENGY_CONTAINER_HUB_URL, 'http://hub:47800');
  assert.equal(spawned[0].env.PENGY_JOIN_TOKEN, 'tok-1');
  assert.equal(spawned[0].env.PENGY_WORKSPACE_ROOT, '/homes/alice/work');
  assert.equal(spawned[0].env.PENGY_PROFILE, 'gpu');

  await adapted.release?.('c-1', 'oidc:alice');
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].providerId, 'prov-c-1');

  const failing = adaptModuleProvisioner('nomad', fakeSdkProvisioner({ failWith: new ProvisionError('quota', 'over limit') }).module);
  await assert.rejects(
    () =>
      failing.start({
        containerId: 'c-2',
        ownerId: 'oidc:alice',
        workspaceId: 'ws-1',
        label: 'Container',
        hubUrl: 'http://hub:47800',
        joinToken: 'tok-2'
      }),
    (error: unknown) => error instanceof ProvisionRefused && error.code === 'over_quota'
  );
});

test('loadProvisioner loads an external hub-sdk provisioner module and resolves { env } options', async () => {
  let receivedOptions: unknown;
  const { module } = fakeSdkProvisioner();
  const loaded = await loadProvisioner(
    'module',
    {
      module: '@acme/provisioner-nomad',
      hubUrl: 'http://hub:47800',
      options: { token: { env: 'NOMAD_TOKEN' } }
    },
    { dataDir: '/tmp', port: 47800 },
    {
      env: { NOMAD_TOKEN: 'secret-nomad-token' },
      logger: silentLogger,
      bundled: {
        '@acme/provisioner-nomad': {
          version: '1.0.0',
          load: async () => ({
            apiVersion: 1,
            default: (options: unknown) => {
              receivedOptions = options;

              return module;
            }
          })
        }
      }
    }
  );

  assert.equal(loaded.provisioner.id, '@acme/provisioner-nomad');
  assert.equal(loaded.hubUrl, 'http://hub:47800');
  assert.deepEqual(receivedOptions, { token: 'secret-nomad-token' });
});

test('provisionerSettings reads PENGY_DOCKER_URL and PENGY_DOCKER_SOCKET_PATH', () => {
  const settings = provisionerSettings(undefined, {
    PENGY_DOCKER_URL: 'http://socket-proxy:2375',
    PENGY_DOCKER_SOCKET_PATH: '/custom/docker.sock'
  });
  assert.equal(settings.dockerUrl, 'http://socket-proxy:2375');
  assert.equal(settings.socketPath, '/custom/docker.sock');
});

test('doctor allows local or omitted blob URL in single-replica mode and rejects it in multi-replica mode', async () => {
  const deployment = resolveDeployment({ preset: 'docker' });
  const probes = {
    isDirectoryWritable: () => true,
    database: async () => ({ dialect: 'sqlite' }),
    blobStore: async () => {},
    pathExists: () => true
  };

  for (const blobUrl of [undefined, 'file:///data/blobs']) {
    const single = await runChecks({ deployment, dataDir: '/tmp', blobUrl, isMultiUser: false, isMultiReplica: false, probes });
    assert.equal(single.find((check) => check.id === 'blobs')?.status, 'ok');

    const multi = await runChecks({ deployment, dataDir: '/tmp', blobUrl, isMultiUser: false, isMultiReplica: true, probes });
    assert.equal(multi.find((check) => check.id === 'blobs')?.status, 'fail');
  }
});
