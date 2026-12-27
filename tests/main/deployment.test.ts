// Step 4: roles and presets, join tokens, the doctor, health, and a computer joining a real server over HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { isProxyBypassed, proxyAgentFor, RuntimeRegistry, startComputeRole } from '@mempengy/core/workspace/remote';
import { startHttpServer } from '@mempengy/server/http-server';
import { runChecks, reportOf, type DoctorInput, type Probes } from '../../apps/server/src/doctor';
import { DeploymentError, resolveDeployment, sharedTrustProblem } from '../../apps/server/src/roles';
import { parseComputeArgs } from '../../apps/cli/src/compute';

test('a preset fills in roles and where commands run, and anything given overrides it', () => {
  const solo = resolveDeployment({});
  assert.deepEqual([...solo.roles].sort(), ['control', 'loop']);
  assert.equal(solo.hasLocalCompute, true);

  const docker = resolveDeployment({ preset: 'docker' });
  assert.equal(docker.hasLocalCompute, false, 'a docker or kubernetes server runs no commands itself');
  assert.equal(resolveDeployment({ preset: 'docker', roles: 'all' }).hasLocalCompute, true, 'roles all brings this machine back');

  assert.deepEqual([...resolveDeployment({ roles: 'compute' }).roles], ['compute']);
  assert.equal(resolveDeployment({ roles: 'compute' }).hasLocalCompute, false);
  assert.deepEqual([...resolveDeployment({ roles: 'control' }).roles].sort(), ['control', 'loop'], 'the loop is part of control in this release');
});

test('roles that cannot work together or yet are refused with a sentence that says what to use', () => {
  assert.throws(() => resolveDeployment({ roles: 'control,compute' }), /compute role runs nothing else/);
  assert.throws(() => resolveDeployment({ roles: 'loop' }), /cannot run apart from the control role yet/);
  assert.throws(
    () => resolveDeployment({ roles: 'banana' }),
    (error) => error instanceof DeploymentError && /not a role/.test(error.message)
  );
  assert.throws(() => resolveDeployment({ preset: 'cluster' }), /not a preset/);
});

test('a server with several users that runs their commands on its own machine must be told that is meant', () => {
  const local = resolveDeployment({ preset: 'team' });

  assert.match(sharedTrustProblem(local, true) ?? '', /acknowledge-shared-trust/);
  assert.equal(sharedTrustProblem(local, false), null, 'one user is fine');
  assert.equal(sharedTrustProblem(resolveDeployment({ preset: 'team', hasAcknowledgedSharedTrust: true }), true), null);
  assert.equal(sharedTrustProblem(resolveDeployment({ preset: 'docker' }), true), null, 'commands run elsewhere');
});

test('a join token works once, for a while, and its secret is only a hash', async () => {
  const registry = new RuntimeRegistry();
  const { token, expiresAt } = await registry.issueJoinToken('alice', 'Work laptop', 'ws-1');

  assert.ok(expiresAt > Date.now());
  const joined = await registry.redeemJoinToken(token);
  assert.match(joined?.credential ?? '', /^pgc_/);
  assert.deepEqual(
    registry.list('alice').map((runtime) => [runtime.label, runtime.workspaceId]),
    [['Work laptop', 'ws-1']]
  );
  assert.equal(await registry.redeemJoinToken(token), null, 'used');

  const expired = await registry.issueJoinToken('alice', 'late', '', -1);
  assert.equal(await registry.redeemJoinToken(expired.token), null, 'out of time');
  const fresh = await registry.issueJoinToken('alice', 'fresh');
  assert.equal(await registry.redeemJoinToken(`${fresh.token.slice(0, -2)}xx`), null, 'wrong secret');
  assert.equal(await registry.redeemJoinToken('pgj_nonsense'), null);
  assert.equal(await registry.redeemJoinToken(undefined), null);
});

const healthy: Probes = {
  isDirectoryWritable: () => true,
  database: async () => ({ dialect: 'postgres', role: { name: 'pengy_app', bypassesRowSecurity: false } }),
  blobStore: async () => undefined,
  commandExists: () => true,
  fetchOk: async () => ({ ok: true, status: 200 }),
  pathExists: () => true,
  sandbox: async () => ({ label: 'Linux bubblewrap' })
};

const inputFor = (overrides: Partial<DoctorInput> & { probes?: Partial<Probes> } = {}): DoctorInput => ({
  deployment: resolveDeployment({ preset: 'docker' }),
  dataDir: '/data',
  isMultiUser: true,
  hubPublicUrl: 'https://pengy.example.com',
  ...overrides,
  probes: { ...healthy, ...overrides.probes }
});

test('doctor says whether commands can be confined, and what to install when they cannot', async () => {
  const withEngine = await runChecks(inputFor({ deployment: resolveDeployment({ preset: 'solo' }), isMultiUser: false }));
  const without = await runChecks(
    inputFor({
      deployment: resolveDeployment({ preset: 'solo' }),
      isMultiUser: false,
      probes: { sandbox: async () => ({ label: null, reason: 'bubblewrap (bwrap) is not installed.' }) }
    })
  );

  assert.equal(withEngine.find((check) => check.id === 'sandbox')?.status, 'ok');
  const warning = without.find((check) => check.id === 'sandbox');
  assert.equal(warning?.status, 'warn');
  assert.match(warning?.message ?? '', /not installed.*Install bubblewrap.*PENGY_ISOLATION=container/s);
});

test('doctor says each problem in one sentence with the next step, and passes a sound setup', async () => {
  const sound = await runChecks(inputFor());
  assert.ok(
    sound.every((check) => check.status === 'ok'),
    reportOf(sound)
  );

  const broken = await runChecks(
    inputFor({
      deployment: resolveDeployment({ preset: 'team' }),
      publicUrl: 'https://other.example.com',
      probes: {
        database: async () => {
          throw new Error('connection refused');
        },
        blobStore: async () => {
          throw new Error('access denied');
        },
        isDirectoryWritable: () => false
      }
    })
  );
  const failed = Object.fromEntries(broken.filter((check) => check.status === 'fail').map((check) => [check.id, check.message]));

  assert.match(failed['database'], /connection refused.*PENGY_DATABASE_URL/);
  assert.match(failed['blobs'], /access denied.*PENGY_BLOB_URL/);
  assert.match(failed['public-url'], /make them the same/);
  assert.match(failed['shared-trust'], /acknowledge-shared-trust/);
  assert.match(failed['data-dir'], /cannot be written/);
  assert.match(reportOf(broken), /problems to fix/);

  const bypassing = await runChecks(
    inputFor({ probes: { database: async () => ({ dialect: 'postgres', role: { name: 'postgres', bypassesRowSecurity: true } }) } })
  );
  assert.equal(bypassing.find((check) => check.id === 'row-security')?.status, 'warn');
});

test('doctor for a compute process checks that it can reach the server and has a way to join', async () => {
  const compute = resolveDeployment({ roles: 'compute' });
  const sound = await runChecks({
    deployment: compute,
    dataDir: '/data',
    isMultiUser: false,
    hubUrl: 'https://hub.example.com',
    hasJoinMaterial: true,
    probes: healthy
  });
  assert.ok(
    sound.every((check) => check.status === 'ok'),
    reportOf(sound)
  );

  const lost = await runChecks({
    deployment: compute,
    dataDir: '/data',
    isMultiUser: false,
    hubUrl: 'https://hub.example.com',
    hasJoinMaterial: false,
    probes: {
      ...healthy,
      fetchOk: async () => {
        throw new Error('getaddrinfo ENOTFOUND hub.example.com');
      }
    }
  });
  assert.match(lost.find((check) => check.id === 'hub')?.message ?? '', /cannot be reached.*HTTPS_PROXY/);
  assert.match(lost.find((check) => check.id === 'join')?.message ?? '', /PENGY_JOIN_TOKEN/);
});

test('a server answers /healthz always, /readyz only while its database does, and takes a join token over HTTP', async () => {
  const registry = new RuntimeRegistry();
  let isReady = true;
  const server = await startHttpServer({
    token: 'master',
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    events: new EventHub(),
    handlers: {},
    compute: registry,
    isReady: async () => isReady,
    roles: ['control', 'loop']
  });
  const get = (path: string) => fetch(`${server.url}${path}`);
  const join = (token: string) =>
    fetch(`${server.url}/api/compute/join`, { method: 'POST', body: JSON.stringify({ token }), headers: { 'content-type': 'application/json' } });
  try {
    const alive = await get('/healthz');
    const ready = await get('/readyz');
    assert.equal(alive.status, 200);
    assert.deepEqual(await ready.json(), { ok: true, roles: ['control', 'loop'] });
    isReady = false;
    const notReady = await get('/readyz');
    const stillAlive = await get('/healthz');
    assert.equal(notReady.status, 503);
    assert.equal(stillAlive.status, 200, 'alive is not the same as ready');

    const { token } = await registry.issueJoinToken('alice', 'laptop');
    const first = await join(token);
    const firstBody = (await first.json()) as { credential: string };
    const again = await join(token);
    assert.equal(first.status, 200);
    assert.match(firstBody.credential, /^pgc_/);
    assert.equal(again.status, 401, 'once only');

    for (let i = 0; i < 9; i++) {
      await join('pgj_nope');
    }

    const slowed = await join('pgj_nope');
    assert.equal(slowed.status, 429, 'guessing is slowed down');
  } finally {
    await server.close();
  }
});

test('a computer joins with a token, keeps its own key, and later starts need no token', async () => {
  const registry = new RuntimeRegistry();
  const server = await startHttpServer({
    token: 'master',
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    events: new EventHub(),
    handlers: {},
    compute: registry
  });
  const dataDir = mkdtempSync(join(tmpdir(), 'joiner-'));
  try {
    const { token } = await registry.issueJoinToken('alice', 'laptop');
    const first = await startComputeRole({ hubUrl: server.url, dataDir, joinToken: token });
    for (let i = 0; i < 60 && !registry.list('alice')[0]?.isConnected; i++) {
      await sleep(50);
    }

    assert.equal(registry.list('alice')[0]?.isConnected, true);
    const kept = readFileSync(join(dataDir, 'credential'), 'utf8');
    assert.match(kept, /^pgc_/);
    first.stop();

    const second = await startComputeRole({ hubUrl: server.url, dataDir });
    for (let i = 0; i < 60 && !registry.list('alice')[0]?.isConnected; i++) {
      await sleep(50);
    }

    assert.equal(registry.list('alice').length, 1, 'the same computer, not a second one');
    assert.equal(registry.list('alice')[0].isConnected, true);
    second.stop();

    await assert.rejects(startComputeRole({ hubUrl: server.url, dataDir: mkdtempSync(join(tmpdir(), 'joiner-')) }), /has not joined a server yet/);
    await assert.rejects(
      startComputeRole({ hubUrl: server.url, dataDir: mkdtempSync(join(tmpdir(), 'joiner-')), joinToken: token }),
      /did not accept the join code/
    );
    assert.ok(existsSync(join(dataDir, 'credential')));
  } finally {
    registry.revokeAll();
    await server.close();
  }
});

test('the compute command reads the join code from the environment, not the command line', () => {
  const parsed = parseComputeArgs(['--hub', 'https://hub.example.com'], { PENGY_JOIN_TOKEN: 'pgj_x.y' });

  assert.equal(parsed.joinToken, 'pgj_x.y');
  assert.equal(parsed.credential, '');
});

test('a proxy is used only for https addresses, and never for a host that NO_PROXY names', async () => {
  const env = { HTTPS_PROXY: 'http://proxy.example:3128', NO_PROXY: 'localhost,.internal.example,10.0.0.5' };

  assert.equal(await proxyAgentFor('http://hub.example.com', env), undefined, 'HTTPS_PROXY is for https');
  assert.equal(await proxyAgentFor('https://hub.internal.example', env), undefined);
  assert.equal(await proxyAgentFor('https://localhost:47800', env), undefined);
  assert.notEqual(await proxyAgentFor('https://hub.example.com', env), undefined);
  assert.equal(await proxyAgentFor('https://hub.example.com', {}), undefined);
  assert.equal(isProxyBypassed('a.b.internal.example', env.NO_PROXY), true);
  assert.equal(isProxyBypassed('notinternal.example', env.NO_PROXY), false);
  assert.equal(isProxyBypassed('anything', '*'), true);
});
