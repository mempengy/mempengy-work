import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHubConfig } from '@mempengy/server/hub/config';
import { createProvisioner, provisionerSettings } from '@mempengy/server/provisioners';

const BASE = `version: 1
authenticators:
  alice:
    module: '@mempengy/authenticator-token'
    options: { token: { env: PATH } }
`;

test('the compute and git sections have safe defaults and refuse what they do not know', () => {
  const plain = parseHubConfig(BASE, '/tmp');
  assert.equal(plain.compute.provisioner, 'none');
  assert.equal(plain.compute.agentMayProvision, 'ask');
  assert.equal(plain.compute.maxRuntimesPerUser, 3);
  assert.equal(plain.compute.readyTimeoutSec, 60);
  assert.equal(plain.compute.podNamePrefix, 'workspace-');
  assert.deepEqual(plain.git, { allowUserCredentials: true, allowedHosts: [], requireApproval: true, servers: { servers: [], allowUserServers: true } });

  const set = parseHubConfig(
    `${BASE}compute: { provisioner: process, agentMayProvision: always, maxRuntimesPerUser: 5, readyTimeoutSec: 30 }\ngit: { allowedHosts: [GitHub.com], requireApproval: false }\n`,
    '/tmp'
  );
  assert.deepEqual(
    [set.compute.provisioner, set.compute.agentMayProvision, set.compute.maxRuntimesPerUser, set.compute.readyTimeoutSec],
    ['process', 'always', 5, 30]
  );
  assert.deepEqual(set.git, {
    allowUserCredentials: true,
    allowedHosts: ['github.com'],
    requireApproval: false,
    servers: { servers: [], allowUserServers: true }
  });

  const withServers = parseHubConfig(
    `${BASE}git:\n  allowUserServers: false\n  servers:\n    - id: corp-gitlab\n      provider: gitlab\n      baseUrl: https://gitlab.corp.internal\n      oauth:\n        clientId: cid-1\n        clientSecret: { env: PATH }\n`,
    '/tmp'
  );
  assert.equal(withServers.git.servers.allowUserServers, false);
  assert.equal(withServers.git.servers.servers.length, 1);
  assert.equal(withServers.git.servers.servers[0].id, 'corp-gitlab');
  assert.equal(withServers.git.servers.servers[0].oauth?.clientSecret, process.env.PATH);

  assert.equal(parseHubConfig(`${BASE}git: { pushBranchPrefix: 'team-x/' }\n`, '/tmp').git.pushBranchPrefix, 'team-x/');
  for (const bad of ['main', '/', 'a b/', '5']) {
    assert.throws(() => parseHubConfig(`${BASE}git: { pushBranchPrefix: '${bad}' }\n`, '/tmp'), /pushBranchPrefix/, bad);
  }

  assert.equal(plain.compute.imagePullPolicy, undefined);
  assert.equal(parseHubConfig(`${BASE}compute: { provisioner: kubernetes, imagePullPolicy: Never }\n`, '/tmp').compute.imagePullPolicy, 'Never');
  assert.throws(() => parseHubConfig(`${BASE}compute: { imagePullPolicy: Sometimes }\n`, '/tmp'), /imagePullPolicy/);
  assert.equal(parseHubConfig(`${BASE}compute: { podNamePrefix: agent- }\n`, '/tmp').compute.podNamePrefix, 'agent-');
  for (const prefix of ['', '-agent', 'Upper-', 'a'.repeat(24)]) {
    assert.throws(() => parseHubConfig(`${BASE}compute: { podNamePrefix: '${prefix}' }\n`, '/tmp'), /podNamePrefix/);
  }

  assert.throws(() => parseHubConfig(`${BASE}compute: { provisioner: nomad }\n`, '/tmp'), /compute\.provisioner/);
  assert.throws(() => parseHubConfig(`${BASE}compute: { agentMayProvision: sometimes }\n`, '/tmp'), /agentMayProvision/);
  assert.throws(() => parseHubConfig(`${BASE}compute: { maxRuntimesPerUser: 0 }\n`, '/tmp'), /maxRuntimesPerUser/);
});

test('the container provisioners read the image, address, placement and profiles', () => {
  const config = parseHubConfig(
    `${BASE}compute: { provisioner: docker, image: 'compute:1', hubUrl: 'http://hub:47800', network: pengy, profiles: [{ id: large, label: Large, memoryMb: 4096, cpus: 2 }] }\n`,
    '/tmp'
  );
  assert.equal(config.compute.provisioner, 'docker');
  assert.equal(config.compute.image, 'compute:1');
  assert.equal(config.compute.network, 'pengy');
  assert.deepEqual(config.compute.profiles, [{ id: 'large', label: 'Large', memoryMb: 4096, cpus: 2 }]);

  assert.throws(() => parseHubConfig(`${BASE}compute: { profiles: [{ id: 'Big One', label: x }] }\n`, '/tmp'), /compute\.profiles\[0\]/);
  assert.throws(() => parseHubConfig(`${BASE}compute: { profiles: [{ id: big, label: Big, cpus: -1 }] }\n`, '/tmp'), /cpus/);
  assert.throws(() => parseHubConfig(`${BASE}compute: { nodeSelector: { pool: 1 } }\n`, '/tmp'), /nodeSelector/);
});

test('a container provisioner is refused without the image or the address a computer reaches the server at', () => {
  const local = { dataDir: '/tmp', port: 1 };
  assert.throws(() => createProvisioner('docker', { hubUrl: 'http://hub' }, local), /compute\.image/);
  assert.throws(() => createProvisioner('docker', { image: 'compute:1' }, local), /compute\.hubUrl/);
  assert.equal(createProvisioner('docker', { image: 'compute:1', hubUrl: 'http://hub' }, local).provisioner.id, 'docker');
  assert.deepEqual(provisionerSettings({}, { PENGY_COMPUTE_IMAGE: 'x:1', PENGY_COMPUTE_HUB_URL: 'http://h' }).image, 'x:1');
});

test('where projects live and when a started computer stops are read, with defaults', () => {
  const plain = parseHubConfig(`${BASE}compute: { provisioner: kubernetes, image: 'c:1', hubUrl: 'http://hub' }\n`, '/tmp');
  assert.deepEqual([plain.compute.workspaceRoot, plain.compute.idleExitMinutes], [undefined, 30]);

  const set = parseHubConfig(`${BASE}compute: { workspaceRoot: /projects, idleExitMinutes: 10 }\n`, '/tmp');
  assert.deepEqual([set.compute.workspaceRoot, set.compute.idleExitMinutes], ['/projects', 10]);
  assert.equal(parseHubConfig(`${BASE}compute: { idleExitMinutes: 0 }\n`, '/tmp').compute.idleExitMinutes, 0, '0 means never');
  assert.throws(() => parseHubConfig(`${BASE}compute: { idleExitMinutes: -1 }\n`, '/tmp'), /idleExitMinutes/);
  assert.throws(() => parseHubConfig(`${BASE}compute: { workspaceRoot: '' }\n`, '/tmp'), /workspaceRoot/);
});

test('the volume settings are gone and say so, instead of being ignored', () => {
  for (const removed of ['persistWorkspace: false', 'volumeSize: 20Gi', 'storageClass: fast']) {
    assert.throws(() => parseHubConfig(`${BASE}compute: { ${removed} }\n`, '/tmp'), /is gone: a started computer's files are scratch space/, removed);
  }
});

test('the workspace folder can come from the environment, and the config wins', () => {
  assert.equal(provisionerSettings(undefined, { PENGY_COMPUTE_WORKSPACE_ROOT: '/from-env' }).workspaceRoot, '/from-env');
  assert.equal(
    provisionerSettings(
      { provisioner: 'docker', agentMayProvision: 'ask', maxRuntimesPerUser: 3, readyTimeoutSec: 60, workspaceRoot: '/from-config' },
      { PENGY_COMPUTE_WORKSPACE_ROOT: '/from-env' }
    ).workspaceRoot,
    '/from-config'
  );
});
