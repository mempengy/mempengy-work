import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHubConfig } from '@mempengy/server/hub/config';

const BASE = `version: 1
authenticators:
  alice:
    module: '@mempengy/authenticator-token'
    options: { token: { env: PATH } }
`;

test('the compute and git sections have safe defaults and refuse what they do not know', () => {
  const plain = parseHubConfig(BASE, '/tmp');
  assert.deepEqual(plain.compute, { provisioner: 'none', agentMayProvision: 'ask', maxRuntimesPerUser: 3, readyTimeoutSec: 60 });
  assert.deepEqual(plain.git, { allowUserCredentials: true, allowedHosts: [], requireApproval: true });

  const set = parseHubConfig(
    `${BASE}compute: { provisioner: process, agentMayProvision: always, maxRuntimesPerUser: 5, readyTimeoutSec: 30 }\ngit: { allowedHosts: [GitHub.com], requireApproval: false }\n`,
    '/tmp'
  );
  assert.deepEqual(set.compute, { provisioner: 'process', agentMayProvision: 'always', maxRuntimesPerUser: 5, readyTimeoutSec: 30 });
  assert.deepEqual(set.git, { allowUserCredentials: true, allowedHosts: ['github.com'], requireApproval: false });

  assert.throws(() => parseHubConfig(`${BASE}compute: { provisioner: kubernetes }\n`, '/tmp'), /compute\.provisioner/);
  assert.throws(() => parseHubConfig(`${BASE}compute: { agentMayProvision: sometimes }\n`, '/tmp'), /agentMayProvision/);
  assert.throws(() => parseHubConfig(`${BASE}compute: { maxRuntimesPerUser: 0 }\n`, '/tmp'), /maxRuntimesPerUser/);
});
