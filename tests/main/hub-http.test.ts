import { describe, it, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT, type JWK, type CryptoKey } from 'jose';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { checkAuthenticatorConformance } from '@mempengy/hub-sdk/testing';
import { createModuleContext } from '@mempengy/hub-sdk/context';
import type { AuthenticatorContext } from '@mempengy/hub-sdk/authenticator';
import createOidcAuthenticator from '@mempengy/authenticator-oidc';
import { startHttpServer, type RunningHttpServer } from '@mempengy/server/http-server';
import { getUser } from '@mempengy/server/identity';
import { parseHubConfig } from '@mempengy/server/hub/config';
import { createHubAuth } from '@mempengy/server/hub/registry';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

interface StubIdp {
  issuer: string;
  sign(claims: Record<string, unknown>, options?: { audience?: string; expiresIn?: string; key?: CryptoKey }): Promise<string>;
  respondWith(body: Record<string, unknown>, status?: number): void;
  /** The token response for one authorization code; other codes get the default. */
  respondForCode(code: string, body: Record<string, unknown>): void;
  tokenRequests: URLSearchParams[];
  close(): Promise<void>;
}

async function startStubIdp(): Promise<StubIdp> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  let tokenBody: Record<string, unknown> = {};
  let tokenStatus = 200;
  const byCode = new Map<string, Record<string, unknown>>();
  const tokenRequests: URLSearchParams[] = [];
  const port = await freePort();
  const issuer = `http://127.0.0.1:${port}`;
  const server: Server = createServer((request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };

    if (request.url === '/.well-known/openid-configuration') {
      send(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        end_session_endpoint: `${issuer}/logout`
      });
    } else if (request.url === '/jwks') {
      send(200, { keys: [jwk] });
    } else if (request.url === '/token' && request.method === 'POST') {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        tokenRequests.push(form);
        send(tokenStatus, byCode.get(form.get('code') ?? '') ?? tokenBody);
      });
    } else {
      send(404, {});
    }
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  return {
    issuer,
    tokenRequests,
    async sign(claims, options = {}) {
      return new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(issuer)
        .setAudience(options.audience ?? 'pengy')
        .setIssuedAt()
        .setExpirationTime(options.expiresIn ?? '5m')
        .sign(options.key ?? privateKey);
    },
    respondWith(body, status = 200) {
      tokenBody = body;
      tokenStatus = status;
    },
    respondForCode(code, body) {
      byCode.set(code, body);
    },
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

async function status(pending: Promise<Response>): Promise<number> {
  const response = await pending;

  return response.status;
}

async function json<Value>(pending: Promise<Response>): Promise<Value> {
  const response = await pending;

  return (await response.json()) as Value;
}

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .filter((pair) => !pair.endsWith('='))
    .join('; ');

describe('Hub sign-in over HTTP', () => {
  let idp: StubIdp;
  let server: RunningHttpServer;
  let base: string;
  const accessToken = 'shared-access-token-123';

  before(async () => {
    idp = await startStubIdp();
    // Not the repository root: its node_modules holds the workspace packages, and a bundled name may not be shadowed from there.
    const configDir = await mkdtemp(join(tmpdir(), 'pengy-hub-'));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    process.env.TEST_HUB_TOKEN = accessToken;
    const config = parseHubConfig(
      `version: 1
publicUrl: ${base}
authenticators:
  token:
    module: '@mempengy/authenticator-token'
    displayName: Access token
    options: { token: { env: TEST_HUB_TOKEN }, name: Ada Lovelace, groups: [hub-admins] }
  oidc:
    module: '@mempengy/authenticator-oidc'
    displayName: Company SSO
    options: { issuer: '${idp.issuer}', clientId: pengy, groupsClaim: groups, nameClaim: preferred_username }
    attributes:
      username: { claim: preferred_username, as: path-segment }
roles:
  admin: { groups: [hub-admins] }
`,
      configDir
    );
    server = await startHttpServer(
      {
        blobs: storageRegistry.createLazyBlobStore('memory:'),
        events: new EventHub(),
        handlers: { 'test:whoami': () => getUser() },
        createHub: (auth) => createHubAuth({ config, auth, sessionKey: 'test-key' })
      },
      port
    );
  });

  after(async () => {
    await server.close();
    await idp.close();
  });

  const whoami = (headers: Record<string, string>) =>
    fetch(`${base}/api/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ channel: 'test:whoami', args: [] })
    });

  it('lists the sign-in methods in discovery and on its own endpoint', async () => {
    const discovery = await json<{
      mode: string;
      auth: string;
      authenticators: { id: string; kind: string; fields?: unknown[] }[];
    }>(fetch(`${base}/.well-known/mempengy`));
    assert.equal(discovery.mode, 'hub');
    assert.equal(discovery.auth, 'hub');
    assert.deepEqual(
      discovery.authenticators.map((entry) => [entry.id, entry.kind]),
      [
        ['token', 'credentials'],
        ['oidc', 'redirect']
      ]
    );
    const providers = await json<{ authenticators: unknown[] }>(fetch(`${base}/api/auth/providers`));
    assert.equal(providers.authenticators.length, 2);
  });

  it('refuses every protected route without a session, and ignores query and bearer access tokens', async () => {
    assert.equal(await status(whoami({})), 401);
    assert.equal(await status(whoami({ authorization: `Bearer ${accessToken}` })), 401);
    assert.equal(await status(fetch(`${base}/api/rpc?token=${accessToken}`, { method: 'POST', body: '{}' })), 401);
    assert.equal(await status(fetch(`${base}/api/auth/login`, { method: 'POST', body: JSON.stringify({ token: accessToken }) })), 401);
  });

  it('signs in with credentials as JSON, as the Hub user, with groups mapped to a role', async () => {
    const wrong = await fetch(`${base}/auth/token/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'not-the-token-value' })
    });
    assert.equal(wrong.status, 401);
    const empty = await fetch(`${base}/auth/token/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: '' })
    });
    assert.equal(empty.status, 401);
    const good = await fetch(`${base}/auth/token/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: accessToken })
    });
    assert.equal(good.status, 200);
    const { token } = (await good.json()) as { token: string };
    const user = await json<{ result: { id: string; issuer: string; groups: string[] } }>(whoami({ authorization: `Bearer ${token}` }));
    assert.equal(user.result.id, 'token:admin');
    assert.equal(user.result.issuer, 'token');
    assert.deepEqual(user.result.groups, ['hub-admins']);
    const session = await fetch(`${base}/api/auth/session`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(session.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await session.json(), {
      authenticated: true,
      host: { name: 'Mempengy Server', mode: 'hub', auth: 'hub' },
      displayName: 'Ada Lovelace',
      account: { name: 'Ada Lovelace', id: 'token:admin' }
    });
    const anonymous = await json<{ authenticated: boolean; displayName?: string; account?: unknown }>(fetch(`${base}/api/bootstrap`));
    assert.equal(anonymous.authenticated, false);
    assert.equal(anonymous.displayName, undefined);
    assert.equal(anonymous.account, undefined);
    const bootstrap = await json<{ displayName?: string; account?: { id?: string } }>(
      fetch(`${base}/api/bootstrap`, { headers: { authorization: `Bearer ${token}` } })
    );
    assert.equal(bootstrap.displayName, 'Ada Lovelace');
    assert.equal(bootstrap.account?.id, 'token:admin');
  });

  it('pairs a Desktop session as the same Hub user, and not at all without a session', async () => {
    const secure = { 'x-forwarded-proto': 'https', 'content-type': 'application/json' };
    assert.equal(await status(fetch(`${base}/api/pairing/code`, { method: 'POST', headers: secure })), 401);
    const signIn = await fetch(`${base}/auth/token/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '8.8.8.8' },
      body: JSON.stringify({ token: accessToken })
    });
    const { token } = (await signIn.json()) as { token: string };
    const issued = await fetch(`${base}/api/pairing/code`, { method: 'POST', headers: { ...secure, authorization: `Bearer ${token}` } });
    const { code } = (await issued.json()) as { code: string };
    const exchange = () => fetch(`${base}/api/pairing/exchange`, { method: 'POST', headers: secure, body: JSON.stringify({ code }) });
    const paired = await json<{ token: string }>(exchange());
    assert.notEqual(paired.token, token);
    const user = await json<{ result: { id: string; groups: string[] } }>(whoami({ authorization: `Bearer ${paired.token}` }));
    assert.equal(user.result.id, 'token:admin');
    const session = await json<{ displayName?: string }>(fetch(`${base}/api/auth/session`, { headers: { authorization: `Bearer ${paired.token}` } }));
    assert.equal(session.displayName, 'Ada Lovelace');
    assert.equal(await status(exchange()), 401, 'a code works once');
  });

  it('serves a form with a CSRF token and refuses a post without it or from another origin', async () => {
    const page = await fetch(`${base}/auth/token/start`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    const html = await page.text();
    const csrf = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
    assert.ok(csrf && html.includes('type="password"'));
    const cookie = cookiesOf(page);
    const form = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
      fetch(`${base}/auth/token/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, ...headers },
        body: new URLSearchParams(fields)
      });
    assert.equal(await status(form({ token: accessToken })), 401);
    assert.equal(await status(form({ token: accessToken, _csrf: csrf! }, { origin: 'https://evil.example' })), 401);
    const ok = await form({ token: accessToken, _csrf: csrf! });
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.get('location'), '/');
    assert.match(cookiesOf(ok), /pengy_session=/);
  });

  it('carries the page to return to through sign-in, and never to another site', async () => {
    const desktop = '/?desktopCallback=http%3A%2F%2F127.0.0.1%3A5000%2Fcb&state=s&challenge=c';
    const list = await fetch(`${base}/auth/login?returnTo=${encodeURIComponent(desktop)}`, { redirect: 'manual' });
    const html = await list.text();
    assert.ok(html.includes(`/auth/oidc/start?returnTo=${encodeURIComponent(desktop)}`));

    const sendForm = async (returnTo: string) => {
      const page = await fetch(`${base}/auth/token/start?returnTo=${encodeURIComponent(returnTo)}`);
      const pageHtml = await page.text();
      const csrf = /name="_csrf" value="([^"]+)"/.exec(pageHtml)![1];
      const hidden = /name="returnTo" value="([^"]*)"/.exec(pageHtml)![1].replaceAll('&amp;', '&');

      return fetch(`${base}/auth/token/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookiesOf(page) },
        body: new URLSearchParams({ token: accessToken, _csrf: csrf, returnTo: hidden })
      });
    };

    const ok = await sendForm(desktop);
    assert.equal(ok.headers.get('location'), desktop);
    for (const hostile of ['//evil.example/x', 'https://evil.example', '/\\evil.example', '/ok\r\nset-cookie: x=1']) {
      const refused = await sendForm(hostile);
      assert.equal(refused.headers.get('location'), '/', hostile);
    }
  });

  it('locks a client out after repeated wrong credentials with a retry time', async () => {
    let last: Response | undefined;
    for (let i = 0; i < 7; i++) {
      last = await fetch(`${base}/auth/token/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '9.9.9.9' },
        body: JSON.stringify({ token: `wrong-${i}` })
      });
    }

    // The forwarded address is only believed from the loopback proxy, which this test is, so the lockout applies.
    assert.equal(last?.status, 429);
    assert.ok(Number(last?.headers.get('retry-after')) > 0);
  });

  async function signInWithOidc(claims: Record<string, unknown>, mint?: (nonce: string) => Promise<Record<string, unknown>>) {
    const start = await fetch(`${base}/auth/oidc/start`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    const target = new URL(start.headers.get('location')!);
    assert.equal(target.origin, idp.issuer);
    assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(target.searchParams.get('redirect_uri'), `${base}/auth/oidc/callback`);
    const nonce = target.searchParams.get('nonce')!;
    const state = target.searchParams.get('state')!;
    idp.respondWith(mint ? await mint(nonce) : { id_token: await idp.sign({ nonce, ...claims }), access_token: 'at', refresh_token: 'rt' });
    const cookie = cookiesOf(start);
    const callback = (query: string, headers: Record<string, string> = { cookie }) =>
      fetch(`${base}/auth/oidc/callback?${query}`, { redirect: 'manual', headers });

    return { state, cookie, callback };
  }

  it('signs in through OIDC end to end, with attributes, and ends at the provider on logout', async () => {
    const login = await signInWithOidc({ sub: 'u-1', preferred_username: 'ada', email: 'ada@example.com', groups: ['hub-admins'] });
    assert.equal(await status(login.callback(`code=abc&state=${login.state}`, {})), 401, 'no browser cookie, no sign-in');
    const done = await login.callback(`code=abc&state=${login.state}`);
    assert.equal(done.status, 302);
    assert.equal(done.headers.get('location'), '/');
    const cookie = cookiesOf(done);
    assert.match(cookie, /pengy_session=/);
    const bootstrap = await json<{ displayName?: string; account?: { name?: string; email?: string; username?: string; id?: string } }>(
      fetch(`${base}/api/bootstrap`, { headers: { cookie } })
    );
    assert.equal(bootstrap.displayName, 'ada');
    assert.deepEqual(bootstrap.account, { name: 'ada', email: 'ada@example.com', username: 'ada', id: 'oidc:u-1' });
    assert.equal(idp.tokenRequests.at(-1)?.get('grant_type'), 'authorization_code');
    assert.ok(idp.tokenRequests.at(-1)?.get('code_verifier'));
    const user = await json<{
      result: { id: string; groups: string[]; attributes: Record<string, string>; credentials?: { accessToken?: string } };
    }>(whoami({ cookie }));
    assert.equal(user.result.id, 'oidc:u-1');
    assert.deepEqual(user.result.groups, ['hub-admins']);
    assert.deepEqual(user.result.attributes, { username: 'ada' });
    assert.equal(user.result.credentials?.accessToken, 'at');

    const replay = await login.callback(`code=abc&state=${login.state}`);
    assert.equal(replay.status, 401, 'a callback works once');

    const out = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie } });
    const body = (await out.json()) as { ok: boolean; redirectUrl?: string };
    assert.equal(new URL(body.redirectUrl!).origin, idp.issuer);
    assert.ok(new URL(body.redirectUrl!).searchParams.get('id_token_hint'));
    assert.equal(await status(whoami({ cookie })), 401);
    const afterLogout = await json<{ authenticated: boolean; account?: unknown }>(fetch(`${base}/api/auth/session`, { headers: { cookie } }));
    assert.equal(afterLogout.authenticated, false);
    assert.equal(afterLogout.account, undefined);
  });

  it('refuses a tampered ID token, a wrong nonce, a user whose attribute is unsafe, and a provider error', async () => {
    const other = await generateKeyPair('RS256');
    const forged = await signInWithOidc({}, async (nonce) => ({
      id_token: await idp.sign({ sub: 'u-2', nonce }, { key: other.privateKey }),
      access_token: 'at'
    }));
    assert.equal(await status(forged.callback(`code=abc&state=${forged.state}`)), 401);

    const replayedToken = await signInWithOidc({}, async () => ({ id_token: await idp.sign({ sub: 'u-2', nonce: 'a-different-nonce' }), access_token: 'at' }));
    assert.equal(await status(replayedToken.callback(`code=abc&state=${replayedToken.state}`)), 401);

    const unsafe = await signInWithOidc({ sub: 'u-3', preferred_username: '../etc' });
    const refusal = await unsafe.callback(`code=abc&state=${unsafe.state}`);
    assert.equal(refusal.status, 403);
    assert.doesNotMatch(cookiesOf(refusal), /pengy_session=/);

    const denied = await signInWithOidc({ sub: 'u-4' });
    assert.equal(await status(denied.callback(`error=access_denied&state=${denied.state}`)), 403);
  });
});

describe('OIDC authenticator conformance', () => {
  it('passes the kit against a stub provider', async () => {
    const idp = await startStubIdp();
    try {
      const callbackUrl = 'http://127.0.0.1:1/auth/oidc/callback';
      const context: AuthenticatorContext = { ...createModuleContext({ configDir: process.cwd() }), callbackUrl };
      const authenticator = createOidcAuthenticator({ issuer: idp.issuer, clientId: 'pengy' }, context);
      const begun = await authenticator.begin!({});
      const saved = begun.state as { state: string; nonce: string };
      let counter = 0;
      const callbackFor = async (claims: Record<string, unknown>, options?: Parameters<StubIdp['sign']>[1], nonce = saved.nonce) => {
        const code = `code-${counter++}`;
        idp.respondForCode(code, { id_token: await idp.sign({ sub: 'u', nonce, ...claims }, options), access_token: 'at' });

        return { request: { method: 'GET' as const, query: { code, state: saved.state }, form: {}, headers: {} }, state: begun.state };
      };

      const other = await generateKeyPair('RS256');
      const problems = await checkAuthenticatorConformance(authenticator, {
        validCallback: await callbackFor({}),
        tamperedCallback: await callbackFor({}, { key: other.privateKey }),
        wrongAudienceCallback: await callbackFor({}, { audience: 'someone-else' }),
        expiredCallback: await callbackFor({}, { expiresIn: '-10m' })
      });
      assert.deepEqual(problems, []);
      const wrongNonce = await callbackFor({}, undefined, 'another-nonce');
      await assert.rejects(authenticator.complete!(wrongNonce.request, wrongNonce.state), { name: 'AuthenticationError' });
    } finally {
      await idp.close();
    }
  });
});
