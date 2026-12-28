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
  assert.deepEqual(plain.git, { allowUserCredentials: true, allowedHosts: [], requireApproval: true });

  const set = parseHubConfig(
    `${BASE}compute: { provisioner: process, agentMayProvision: always, maxRuntimesPerUser: 5, readyTimeoutSec: 30 }\ngit: { allowedHosts: [GitHub.com], requireApproval: false }\n`,
    '/tmp'
  );
  assert.deepEqual(
    [set.compute.provisioner, set.compute.agentMayProvision, set.compute.maxRuntimesPerUser, set.compute.readyTimeoutSec],
    ['process', 'always', 5, 30]
  );
  assert.deepEqual(set.git, { allowUserCredentials: true, allowedHosts: ['github.com'], requireApproval: false });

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
