import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AuthenticationError, ProvisionError } from '@mempengy/hub-sdk/errors';
import type { Authenticator } from '@mempengy/hub-sdk/authenticator';
import type { Provisioner, RuntimeHandle } from '@mempengy/hub-sdk/provisioner';
import { checkAuthenticatorConformance, checkProvisionerConformance, createSpawnRequest, findAuthResultProblems } from '@mempengy/hub-sdk/testing';

function createCredentialsAuthenticator(overrides: Partial<Authenticator> = {}): Authenticator {
  return {
    apiVersion: 1,
    kind: 'credentials',
    fields: [
      { name: 'username', label: 'Username' },
      { name: 'password', label: 'Password', secret: true }
    ],
    async verify(credentials) {
      if (credentials.username === 'ada' && credentials.password === 'right') {
        return { subject: 'ada', claims: { uid: 1001 }, groups: ['researchers'] };
      }

      throw new AuthenticationError('invalid', 'Invalid username or password');
    },
    ...overrides
  };
}

const credentialFixtures = {
  validCredentials: { username: 'ada', password: 'right' },
  wrongPassword: { username: 'ada', password: 'wrong' },
  unknownUser: { username: 'nobody', password: 'wrong' }
};

describe('authenticator conformance kit', () => {
  it('passes a correct credentials authenticator', async () => {
    assert.deepEqual(await checkAuthenticatorConformance(createCredentialsAuthenticator(), credentialFixtures), []);
  });

  it('catches an empty password that signs in (anonymous bind)', async () => {
    const leaky = createCredentialsAuthenticator({
      async verify(credentials) {
        if (!credentials.password) {
          return { subject: credentials.username, claims: {} };
        }

        throw new AuthenticationError('invalid');
      }
    });
    const problems = await checkAuthenticatorConformance(leaky, { wrongPassword: credentialFixtures.wrongPassword });
    assert.ok(problems.some((problem) => /empty password/.test(problem)));
  });

  it('catches different errors for an unknown user and a wrong password', async () => {
    const revealing = createCredentialsAuthenticator({
      async verify(credentials) {
        throw new AuthenticationError('invalid', credentials.username === 'ada' ? 'Wrong password' : 'No such user');
      }
    });
    const problems = await checkAuthenticatorConformance(revealing, credentialFixtures);
    assert.ok(problems.some((problem) => /reveals which accounts exist/.test(problem)));
  });

  it('catches an untyped failure and a malformed result', async () => {
    const untyped = createCredentialsAuthenticator({
      async verify() {
        throw new Error('ldap down');
      }
    });
    const untypedProblems = await checkAuthenticatorConformance(untyped, { wrongPassword: credentialFixtures.wrongPassword });
    assert.ok(untypedProblems.some((problem) => /plain error/.test(problem)));
    assert.ok(findAuthResultProblems({ subject: '', claims: [] }).length >= 2);
  });

  it('checks a redirect authenticator: tampered and expired callbacks', async () => {
    const redirect: Authenticator = {
      apiVersion: 1,
      kind: 'redirect',
      async begin() {
        return { redirectUrl: 'https://idp.example/authorize?x=1', state: { nonce: 'n' } };
      },
      async complete(request) {
        if (request.query.code === 'good') {
          return { subject: 'u1', claims: {} };
        }

        throw new AuthenticationError(request.query.code === 'old' ? 'expired' : 'invalid');
      }
    };
    const callback = (code: string) => ({ request: { method: 'GET' as const, query: { code }, form: {}, headers: {} }, state: { nonce: 'n' } });
    assert.deepEqual(
      await checkAuthenticatorConformance(redirect, { validCallback: callback('good'), tamperedCallback: callback('bad'), expiredCallback: callback('old') }),
      []
    );
    const problems = await checkAuthenticatorConformance(redirect, { tamperedCallback: callback('good') });
    assert.ok(problems.some((problem) => /tamperedCallback/.test(problem)));
  });
});

function createMemoryProvisioner(runtimes: Map<string, RuntimeHandle> = new Map()): Provisioner {
  const stopped = new Set<string>();

  return {
    apiVersion: 1,
    serves: () => ({ mount: true, stage: false, scoped: false, enforcesReadOnly: false }),
    async spawn(request) {
      if (request.user.attributes.uid === 0) {
        throw new ProvisionError('invalidIdentity');
      }

      const existing = runtimes.get(request.runtimeId);
      if (existing) {
        return existing;
      }

      const handle = { runtimeId: request.runtimeId, providerId: `pod-${runtimes.size + 1}` };
      runtimes.set(request.runtimeId, handle);

      return handle;
    },
    async status(handle) {
      return stopped.has(handle.runtimeId) ? 'stopped' : 'running';
    },
    async stop(handle) {
      stopped.add(handle.runtimeId);
      runtimes.delete(handle.runtimeId);
    },
    async list() {
      return [...runtimes.values()];
    }
  };
}

describe('provisioner conformance kit', () => {
  it('passes a correct provisioner, including restart adoption and a typed refusal', async () => {
    const runtimes = new Map<string, RuntimeHandle>();
    const problems = await checkProvisionerConformance(createMemoryProvisioner(runtimes), {
      restart: async () => createMemoryProvisioner(runtimes),
      refused: { request: createSpawnRequest({ user: { id: 'x', groups: [], attributes: { uid: 0 } } }), kind: 'invalidIdentity' }
    });
    assert.deepEqual(problems, []);
  });

  it('catches a spawn that is not idempotent', async () => {
    const base = createMemoryProvisioner();
    let counter = 0;
    const duplicating: Provisioner = {
      ...base,
      async spawn(request) {
        counter++;

        return { runtimeId: request.runtimeId, providerId: `pod-${counter}` };
      }
    };
    const problems = await checkProvisionerConformance(duplicating);
    assert.ok(problems.some((problem) => /not idempotent/.test(problem)));
  });

  it('catches a module that cannot list live runtimes after a restart, and an untyped refusal', async () => {
    const problems = await checkProvisionerConformance(createMemoryProvisioner(), {
      restart: async () => createMemoryProvisioner(new Map()),
      refused: { request: createSpawnRequest(), kind: 'capacity' }
    });
    assert.ok(problems.some((problem) => /cannot list a live runtime/.test(problem)));
    assert.ok(problems.some((problem) => /refused: spawn succeeded/.test(problem)));
  });
});
