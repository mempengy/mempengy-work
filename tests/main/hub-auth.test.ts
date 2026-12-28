import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AuthenticationError } from '@mempengy/hub-sdk/errors';
import { silentLogger } from '@mempengy/hub-sdk/context';
import type { Authenticator } from '@mempengy/hub-sdk/authenticator';
import { checkAuthenticatorConformance } from '@mempengy/hub-sdk/testing';
import createTokenAuthenticator from '@mempengy/authenticator-token';
import { ServerAuth } from '@mempengy/server/auth';
import { AttributeError, extractAttributes } from '@mempengy/server/hub/attributes';
import { parseHubConfig, resolveEnvironmentReferences, type AuthenticatorConfig } from '@mempengy/server/hub/config';
import { HubAuth, SignInFailure } from '@mempengy/server/hub/hub-auth';
import { InMemoryLoginStateStore } from '@mempengy/server/hub/login-state';
import { SecretBox } from '@mempengy/server/hub/secret-box';
import { LoginThrottle } from '@mempengy/server/hub/throttle';

describe('attributes', () => {
  const specs = {
    username: { claim: 'preferred_username', as: 'path-segment' as const },
    uid: { claim: 'posix.uid', as: 'integer' as const, min: 1000, required: true, missingMessage: 'Your account has no Linux user ID, ask your administrator' },
    shell: { claim: 'shell', as: 'string' as const, fallback: '/bin/bash' }
  };

  it('reads typed values, including nested claims and string integers', () => {
    assert.deepEqual(extractAttributes(specs, { preferred_username: 'ada', posix: { uid: '1001' } }), { username: 'ada', uid: 1001, shell: '/bin/bash' });
  });

  it('rejects a path segment that could escape a directory, and never falls back for a present value', () => {
    for (const value of ['a/b', '..', 'a..b', '', 'a\0b', 'a\\b']) {
      assert.throws(() => extractAttributes(specs, { preferred_username: value, posix: { uid: 1001 } }), AttributeError, JSON.stringify(value));
    }

    assert.throws(() => extractAttributes(specs, { preferred_username: 'ada', posix: { uid: 5 } }), AttributeError);
    assert.throws(() => extractAttributes({ uid: { claim: 'uid', as: 'integer' } }, { uid: 7.5 }), AttributeError);
  });

  it('shows the administrator message for a missing required value, and leaves a missing optional one out', () => {
    assert.throws(
      () => extractAttributes(specs, { preferred_username: 'ada' }),
      (error: unknown) => error instanceof AttributeError && error.isMissing && /no Linux user ID/.test(error.message)
    );
    assert.deepEqual(extractAttributes({ username: specs.username }, {}), {});
  });
});

describe('hub configuration', () => {
  it('parses authenticators, roles and the public address', () => {
    const config = parseHubConfig(
      `version: 1
publicUrl: https://hub.example.com/ignored/path
authenticators:
  corp:
    module: '@mempengy/authenticator-oidc'
    displayName: Company SSO
    options: { issuer: 'https://idp.example.com', clientId: pengy }
    attributes:
      username: { claim: preferred_username, as: path-segment }
roles:
  admin: { groups: [hub-admins] }
`,
      '/etc/hub'
    );
    assert.equal(config.publicUrl, 'https://hub.example.com');
    assert.deepEqual(config.adminGroups, ['hub-admins']);
    assert.equal(config.authenticators[0].displayName, 'Company SSO');
    assert.equal(config.authenticators[0].refreshAfterSeconds, 3600);
    assert.equal(config.authenticators[0].attributes.username.as, 'path-segment');
  });

  it('refuses bad ids, versions and attribute types', () => {
    assert.throws(() => parseHubConfig('version: 2', '/'), /version/);
    assert.throws(() => parseHubConfig('version: 1\nauthenticators:\n  Bad Id: { module: x }', '/'), /authenticator ID/);
    assert.throws(() => parseHubConfig('version: 1\nauthenticators:\n  a: { module: x, attributes: { n: { claim: c, as: float } } }', '/'), /attribute/);
  });

  it('resolves { env: NAME } and fails on a missing variable', () => {
    assert.deepEqual(resolveEnvironmentReferences({ secret: { env: 'S' }, list: [{ env: 'S' }], keep: 1 }, { S: 'x' }), { secret: 'x', list: ['x'], keep: 1 });
    assert.throws(() => resolveEnvironmentReferences({ env: 'MISSING' }, {}), /MISSING/);
  });
});

describe('secret box and throttle', () => {
  it('opens only what it sealed, and detects tampering and another key', () => {
    const box = new SecretBox('key-one');
    const sealed = box.seal({ refreshToken: 'secret-token' });
    assert.ok(!sealed.includes('secret-token'));
    assert.deepEqual(box.open(sealed), { refreshToken: 'secret-token' });
    assert.equal(new SecretBox('key-two').open(sealed), undefined);
    assert.equal(box.open(`${sealed.slice(0, -2)}AA`), undefined);
  });

  it('locks a key out after the limit and frees it when failures leave the window', () => {
    let now = 0;
    const throttle = new LoginThrottle({ maxFailures: 3, windowMs: 1000, now: () => now });
    for (let i = 0; i < 3; i++) {
      assert.equal(throttle.retryAfterSeconds('k'), 0);
      throttle.recordFailure('k');
    }

    assert.ok(throttle.retryAfterSeconds('k') > 0);
    assert.equal(throttle.retryAfterSeconds('other'), 0);
    now = 1001;
    assert.equal(throttle.retryAfterSeconds('k'), 0);
  });
});

function createDirectoryAuthenticator(
  calls: { verify: number; refresh: number; logout: number },
  behaviour: { refresh?: () => Promise<unknown> } = {}
): Authenticator {
  return {
    apiVersion: 1,
    kind: 'credentials',
    fields: [
      { name: 'username', label: 'Username' },
      { name: 'password', label: 'Password', secret: true }
    ],
    async verify(credentials) {
      calls.verify++;
      if (credentials.username === 'ada' && credentials.password === 'right') {
        return {
          subject: 'ada',
          name: 'Ada',
          email: 'ada@example.com',
          groups: ['researchers'],
          claims: { uid: 1001 },
          sessionState: { refresh: 'refresh-secret' },
          credentials: { accessToken: 'access-secret' }
        };
      }

      if (credentials.username === 'evil' && credentials.password === 'right') {
        return { subject: 'other:ada', claims: {}, groups: ['hub-admins'] };
      }

      throw new AuthenticationError('invalid', 'Invalid username or password');
    },
    async refresh(session) {
      calls.refresh++;
      if (behaviour.refresh) {
        return (await behaviour.refresh()) as never;
      }

      return { subject: session.subject, groups: ['researchers', 'hub-admins'], claims: { uid: 1001 } };
    },
    async logout() {
      calls.logout++;

      return { redirectUrl: 'https://idp.example.com/logout' };
    }
  };
}

function createHub(
  instance: Authenticator,
  overrides: Partial<AuthenticatorConfig> = {},
  clock = { now: Date.now() },
  identities?: ConstructorParameters<typeof HubAuth>[0]['identities']
) {
  const sessions = new ServerAuth(undefined, undefined, undefined, true);
  const config: AuthenticatorConfig = {
    id: 'ldap',
    module: 'x',
    displayName: 'Directory',
    options: {},
    attributes: { uid: { claim: 'uid', as: 'integer' }, username: { claim: 'sub', as: 'path-segment' } },
    refreshAfterSeconds: 3600,
    ...overrides
  };
  const hub = new HubAuth({
    authenticators: [{ config, instance }],
    adminGroups: ['hub-admins'],
    auth: sessions,
    loginState: new InMemoryLoginStateStore(),
    box: new SecretBox('test'),
    throttle: new LoginThrottle({ maxFailures: 3, windowMs: 60_000 }),
    logger: silentLogger,
    identities,
    now: () => clock.now
  });

  return { hub, sessions, clock };
}

describe('HubAuth', () => {
  it('signs in, namespaces the user id, extracts attributes and keeps secrets out of the clear', async () => {
    const calls = { verify: 0, refresh: 0, logout: 0 };
    const { hub, sessions } = createHub(createDirectoryAuthenticator(calls));
    const { sessionId } = await hub.verify('ldap', { username: 'ada', password: 'right' }, '1.1.1.1');
    const record = await sessions.getSession(sessionId);
    assert.equal(record?.user?.id, 'ldap:ada');
    assert.deepEqual(record?.user?.attributes, { uid: 1001, username: 'ada' });
    assert.equal(record?.user?.role, 'member');
    assert.ok(!JSON.stringify(record).includes('refresh-secret') && !JSON.stringify(record).includes('access-secret'));
    const user = hub.userOf(record!);
    assert.equal(user?.credentials?.accessToken, 'access-secret');
    assert.equal(user?.issuer, 'ldap');
  });

  it('tells what the sign-in said about the person, from the session and nowhere else', async () => {
    const heard: { ownerId: string; groups: string[]; attributes: Record<string, string | number> }[] = [];
    const { hub, sessions } = createHub(
      createDirectoryAuthenticator({ verify: 0, refresh: 0, logout: 0 }),
      {},
      { now: Date.now() },
      {
        note: (ownerId, identity) => heard.push({ ownerId, ...identity })
      }
    );
    const { sessionId } = await hub.verify('ldap', { username: 'ada', password: 'right' }, '1.1.1.1');
    assert.equal(heard.length, 0, 'signing in is not a request that needs it');
    hub.userOf((await sessions.getSession(sessionId))!);
    assert.deepEqual(heard, [{ ownerId: 'ldap:ada', groups: ['researchers'], attributes: { uid: 1001, username: 'ada' } }]);
  });

  it('keeps a module inside its own namespace and does not trust its group claim beyond the mapping', async () => {
    const { hub, sessions } = createHub(createDirectoryAuthenticator({ verify: 0, refresh: 0, logout: 0 }));
    const { sessionId } = await hub.verify('ldap', { username: 'evil', password: 'right' }, '1.1.1.1');
    const record = await sessions.getSession(sessionId);
    assert.equal(record?.user?.id, 'ldap:other:ada');
    assert.equal(record?.user?.role, 'admin');
  });

  it('never passes an empty secret to the module, and locks out after repeated failures', async () => {
    const calls = { verify: 0, refresh: 0, logout: 0 };
    const { hub } = createHub(createDirectoryAuthenticator(calls));
    await assert.rejects(
      hub.verify('ldap', { username: 'ada', password: '' }, '2.2.2.2'),
      (error: unknown) => error instanceof SignInFailure && error.kind === 'invalid'
    );
    assert.equal(calls.verify, 0);
    await assert.rejects(hub.verify('ldap', { username: 'ada', password: 'wrong' }, '2.2.2.2'));
    await assert.rejects(hub.verify('ldap', { username: 'ada', password: 'wrong' }, '3.3.3.3'));
    const before = calls.verify;
    await assert.rejects(
      hub.verify('ldap', { username: 'ada', password: 'right' }, '4.4.4.4'),
      (error: unknown) => error instanceof SignInFailure && error.kind === 'throttled' && (error.retryAfterSeconds ?? 0) > 0
    );
    assert.equal(calls.verify, before); // the account is locked, so the right password is not even tried
  });

  it('gives the same words for an unknown user and a wrong password', async () => {
    const { hub } = createHub(createDirectoryAuthenticator({ verify: 0, refresh: 0, logout: 0 }));
    const failures: SignInFailure[] = [];
    for (const [index, credentials] of [
      { username: 'nobody', password: 'x' },
      { username: 'ada', password: 'x' }
    ].entries()) {
      try {
        await hub.verify('ldap', credentials, `5.5.5.${index}`);
      } catch (error) {
        failures.push(error as SignInFailure);
      }
    }

    assert.equal(failures[0].message, failures[1].message);
    assert.equal(failures[0].kind, failures[1].kind);
  });

  it('refreshes after the configured age and applies new groups', async () => {
    const calls = { verify: 0, refresh: 0, logout: 0 };
    const { hub, sessions, clock } = createHub(createDirectoryAuthenticator(calls));
    const { sessionId } = await hub.verify('ldap', { username: 'ada', password: 'right' }, '1.1.1.1');
    await hub.fresh(sessionId);
    assert.equal(calls.refresh, 0);
    clock.now += 3601_000;
    const refreshed = await hub.fresh(sessionId);
    assert.equal(calls.refresh, 1);
    assert.equal(refreshed?.user?.role, 'admin');
    const stored = await sessions.getSession(sessionId);
    assert.equal(stored?.user?.role, 'admin');
  });

  it('ends the session when the module returns null, a different subject, or an attribute that no longer validates', async () => {
    for (const refresh of [
      async () => null,
      async () => ({ subject: 'someone-else', claims: { uid: 1 } }),
      async () => ({ subject: 'ada', claims: { uid: 'not-a-number' } })
    ]) {
      const { hub, sessions, clock } = createHub(createDirectoryAuthenticator({ verify: 0, refresh: 0, logout: 0 }, { refresh }));
      const { sessionId } = await hub.verify('ldap', { username: 'ada', password: 'right' }, '1.1.1.1');
      clock.now += 3601_000;
      assert.equal(await hub.fresh(sessionId), undefined);
      assert.equal(await sessions.hasSession(sessionId), false);
    }
  });

  it('keeps a session while the provider is down, until its claims are too old', async () => {
    const down = async () => {
      throw new AuthenticationError('unavailable');
    };

    const { hub, clock } = createHub(createDirectoryAuthenticator({ verify: 0, refresh: 0, logout: 0 }, { refresh: down }), { maxClaimAgeSeconds: 7200 });
    const { sessionId } = await hub.verify('ldap', { username: 'ada', password: 'right' }, '1.1.1.1');
    clock.now += 3601_000;
    assert.ok(await hub.fresh(sessionId));
    clock.now += 4000_000;
    assert.equal(await hub.fresh(sessionId), undefined);
  });

  it('asks the module for a logout address and always ends the session', async () => {
    const calls = { verify: 0, refresh: 0, logout: 0 };
    const { hub, sessions } = createHub(createDirectoryAuthenticator(calls));
    const { sessionId } = await hub.verify('ldap', { username: 'ada', password: 'right' }, '1.1.1.1');
    assert.deepEqual(await hub.logout(sessionId), { redirectUrl: 'https://idp.example.com/logout' });
    assert.equal(await sessions.hasSession(sessionId), false);
  });

  it('does not leak a module crash message', async () => {
    const crashing: Authenticator = {
      apiVersion: 1,
      kind: 'credentials',
      fields: [{ name: 'password', label: 'Password', secret: true }],
      async verify() {
        throw new Error('bind failed for password hunter2');
      }
    };
    const { hub } = createHub(crashing);
    await assert.rejects(
      hub.verify('ldap', { password: 'x' }, '1.1.1.1'),
      (error: unknown) => error instanceof SignInFailure && error.kind === 'unavailable' && !/hunter2/.test(error.message)
    );
  });
});

describe('token authenticator', () => {
  const token = 'a-long-shared-access-token';

  it('passes the conformance kit', async () => {
    const authenticator = createTokenAuthenticator({ token, groups: ['hub-admins'] });
    const problems = await checkAuthenticatorConformance(authenticator, { validCredentials: { token }, wrongPassword: { token: 'wrong-token-value-here' } });
    assert.deepEqual(problems, []);
  });

  it('refuses a short token at startup', () => {
    assert.throws(() => createTokenAuthenticator({ token: 'short' }), /at least 16/);
  });
});
