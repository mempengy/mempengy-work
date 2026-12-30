// Deployment presets, roles, doctor checks, and server health/readiness endpoints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { startHttpServer } from '@mempengy/server/http-server';
import { runChecks, reportOf, type DoctorInput, type Probes } from '../../apps/server/src/doctor';
import { DeploymentError, resolveDeployment, sharedTrustProblem } from '../../apps/server/src/roles';

test('a preset fills in roles and defaults to docker', () => {
  const defaulted = resolveDeployment({});
  assert.equal(defaulted.preset, 'docker');
  assert.deepEqual([...defaulted.roles].sort(), ['control', 'loop']);
  assert.equal(defaulted.hasLocalCompute, false);

  const kubernetes = resolveDeployment({ preset: 'kubernetes' });
  assert.equal(kubernetes.preset, 'kubernetes');
  assert.equal(kubernetes.hasLocalCompute, false);
  assert.deepEqual([...resolveDeployment({ roles: 'control' }).roles].sort(), ['control', 'loop']);
});

test('unknown or invalid roles and presets are refused', () => {
  assert.throws(() => resolveDeployment({ roles: 'loop' }), /cannot run apart from the control role/);
  assert.throws(
    () => resolveDeployment({ roles: 'banana' }),
    (error) => error instanceof DeploymentError && /not a role/.test(error.message)
  );
  assert.throws(() => resolveDeployment({ preset: 'cluster' }), /not a preset/);
  assert.throws(() => resolveDeployment({ preset: 'solo' }), /not a preset/);
});

test('a server with several users that runs local child processes must acknowledge shared trust', () => {
  const local = { ...resolveDeployment({ preset: 'docker' }), hasLocalCompute: true };

  assert.match(sharedTrustProblem(local, true) ?? '', /acknowledge-shared-trust/);
  assert.equal(sharedTrustProblem(local, false), null, 'one user is fine');
  assert.equal(sharedTrustProblem({ ...local, hasAcknowledgedSharedTrust: true }, true), null);
  assert.equal(sharedTrustProblem(resolveDeployment({ preset: 'docker' }), true), null, 'containers run isolated');
});

const healthy: Probes = {
  isDirectoryWritable: () => true,
  database: async () => ({ dialect: 'postgres', role: { name: 'pengy_app', bypassesRowSecurity: false } }),
  blobStore: async () => undefined,
  pathExists: () => true
};

const inputFor = (overrides: Partial<DoctorInput> & { probes?: Partial<Probes> } = {}): DoctorInput => ({
  deployment: resolveDeployment({ preset: 'docker' }),
  dataDir: '/data',
  blobUrl: 's3://test-bucket/prefix',
  isMultiUser: true,
  hubPublicUrl: 'https://pengy.example.com',
  ...overrides,
  probes: { ...healthy, ...overrides.probes }
});

test('doctor says each problem in one sentence with the next step, and passes a sound setup', async () => {
  const sound = await runChecks(inputFor());
  assert.ok(
    sound.every((check) => check.status === 'ok'),
    reportOf(sound)
  );

  const broken = await runChecks(
    inputFor({
      publicUrl: 'https://other.example.com',
      probes: {
        database: async () => {
          throw new Error('connection refused');
        },
        blobStore: async () => {
          throw new Error('permission denied');
        }
      }
    })
  );
  assert.equal(broken.find((check) => check.id === 'database')?.status, 'fail');
  assert.equal(broken.find((check) => check.id === 'blobs')?.status, 'fail');
  assert.equal(broken.find((check) => check.id === 'public-url')?.status, 'fail');
  assert.match(reportOf(broken), /3 problems to fix/);
});

test('healthz and readyz reflect database readiness', async () => {
  let isReady = true;
  const server = await startHttpServer(
    {
      token: 'test-token',
      isReady: async () => isReady,
      roles: ['control', 'loop'],
      events: new EventHub(),
      blobs: storageRegistry.createLazyBlobStore('memory:'),
      handlers: {}
    },
    0,
    '127.0.0.1'
  );

  try {
    const ok = await fetch(`${server.url}/readyz`);
    assert.equal(ok.status, 200);
    isReady = false;
    const down = await fetch(`${server.url}/readyz`);
    assert.equal(down.status, 503);
    const live = await fetch(`${server.url}/healthz`);
    assert.equal(live.status, 200);
  } finally {
    await server.close();
  }
});

test('doctor requires a remote blob store without credentials in its URL', async () => {
  for (const blobUrl of [undefined, '', 'file:/data/blobs', 'memory:', 'https://example.com', 's3://user:secret@bucket/path']) {
    const checks = await runChecks(inputFor({ blobUrl }));
    assert.equal(checks.find((check) => check.id === 'blobs')?.status, 'fail');
    assert.ok(!reportOf(checks).includes('secret@'));
  }
});
