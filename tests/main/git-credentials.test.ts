import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { normalizePathPrefix } from '@mempengy/core/git-hosting/accounts';
import { createGitOAuthPendingStore } from '@mempengy/core/git-hosting/pending-store';
import { GitHosting } from '@mempengy/core/git-hosting/hosting';
import { defineGitProvider } from '@mempengy/core/git-hosting/contract';
import { Renewals } from '@mempengy/core/container/control/renewals';
import { runUnscoped } from '@mempengy/core/ownership';
import { mainFeatures } from '@mempengy/features/main';

const cipher = {
  available: () => true,
  encrypt: (plain: string) => `enc:${Buffer.from(plain).toString('base64')}`,
  decrypt: (sealed: string) => Buffer.from(sealed.slice(4), 'base64').toString('utf8')
};
const providers = mainFeatures.flatMap((feature) => feature.gitProviders ?? []);

describe('git hosting: servers, accounts, subpaths, HA OAuth and 401 refresh', () => {
  let db: AppDb;

  before(async () => {
    db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  });
  after(async () => {
    await db.destroy();
  });

  it('encrypts secrets at rest, normalizes path prefixes, and matches longest prefix', async () => {
    const hosting = new GitHosting({
      db,
      cipher,
      providers,
      redirect: { kind: 'loopback' },
      appName: 'Pengy Test',
      canKeepClientSecrets: false
    });
    const broad = await hosting.accounts.add('alice', { serverId: 'github', label: 'Broad', method: 'token', secret: 'ghp_broad' });
    const scoped = await hosting.accounts.add('alice', { serverId: 'github', label: 'Acme', method: 'token', pathPrefix: '/Acme/', secret: 'ghp_acme' });
    assert.equal(normalizePathPrefix('/Acme/'), 'acme/');
    assert.equal(normalizePathPrefix('acme/app.git'), 'acme/app');

    const stored = await runUnscoped(() => db.selectFrom('git_accounts').selectAll().where('id', '=', broad.id).executeTakeFirstOrThrow());
    assert.notEqual(stored.secret, 'ghp_broad');
    assert.equal((await hosting.find('alice', 'github.com', '/acme/repo.git'))?.id, scoped.id);
    assert.equal((await hosting.find('alice', 'github.com', '/other/repo.git'))?.id, broad.id);
    assert.equal(await hosting.find('bob', 'github.com', '/acme/repo.git'), null);
    await hosting.dispose();
  });

  it('supports multiple subpath servers on one host and strips basePath when matching pathPrefix', async () => {
    const hosting = new GitHosting({
      db,
      cipher,
      providers,
      redirect: { kind: 'loopback' },
      appName: 'Pengy Test',
      canKeepClientSecrets: false
    });
    const gl = await hosting.addServer('sub', { providerId: 'gitlab', baseUrl: 'https://git.corp.internal/gitlab', label: 'Corp GitLab' });
    const plain = await hosting.addServer('sub', { providerId: 'plain-git', baseUrl: 'https://git.corp.internal/plain', label: 'Corp Plain' });
    const glAcc = await hosting.accounts.add('sub', { serverId: gl.id, label: 'GL Acme', method: 'token', pathPrefix: 'acme', secret: 'glpat_1' });
    const plainAcc = await hosting.accounts.add('sub', {
      serverId: plain.id,
      label: 'Plain',
      method: 'password',
      username: 'u',
      secret: 'p'
    });

    assert.equal((await hosting.find('sub', 'git.corp.internal', '/gitlab/acme/app.git/info/refs'))?.id, glAcc.id);
    assert.equal((await hosting.find('sub', 'git.corp.internal', '/plain/other/app.git/info/refs'))?.id, plainAcc.id);
    await hosting.dispose();
  });

  it('preserves existing accounts when an admin YAML entry overrides a public server with a custom id', async () => {
    const initial = new GitHosting({ db, cipher, providers, redirect: { kind: 'loopback' }, appName: 'Pengy Test', canKeepClientSecrets: false });
    const acc = await initial.accounts.add('admin-ov', { serverId: 'github', label: 'Personal', method: 'token', secret: 'ghp_keep' });
    await initial.dispose();

    const overridden = new GitHosting({
      db,
      cipher,
      providers,
      admin: {
        allowUserServers: true,
        servers: [{ id: 'acme-github', provider: 'github', baseUrl: 'https://github.com', label: 'Acme GitHub', oauth: { clientId: 'custom-id' } }]
      },
      redirect: { kind: 'loopback' },
      appName: 'Pengy Test',
      canKeepClientSecrets: true,
      isStrict: true
    });
    const list = await overridden.list('admin-ov');
    assert.equal(list.length, 1);
    assert.equal(list[0].id, acc.id);
    assert.equal(list[0].serverId, 'acme-github');
    await overridden.dispose();
  });

  it('refreshes an OAuth token once on 401 and retries, using Basic client auth when configured', async () => {
    const authHeadersSeen: string[] = [];
    let apiCalls = 0;
    const confidentialProvider = defineGitProvider({
      id: 'conf-test',
      publicServers: [{ id: 'conf-test', baseUrl: 'https://conf.example', label: 'Conf' }],
      canSelfHost: false,
      auth: {
        methods: ['oauth', 'token'],
        oauth: {
          flow: 'pkce',
          clientType: 'confidential',
          clientAuth: 'basic',
          scopes: ['read'],
          endpoints: (server) => ({ authorize: `${server.baseUrl}/auth`, token: `${server.baseUrl}/token` })
        },
        setupHelp: (server) => ({ tokenUrl: `${server.baseUrl}/tokens`, appRegistrationUrl: `${server.baseUrl}/apps` })
      },
      transport: { cloneUsername: 'x', apiOrigins: (server) => [server.baseUrl], isApiPath: () => true },
      remotes: { parseChangeRequestPath: () => null, repoUrl: (s, slug) => `${s.baseUrl}/${slug}`, cloneUrl: (s, slug) => `${s.baseUrl}/${slug}.git` },
      identify: async () => ({ handle: '@u' })
    });

    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url === 'https://conf.example/token') {
        authHeadersSeen.push(headers.get('authorization') ?? '');

        return new Response(JSON.stringify({ access_token: 'fresh-tok', refresh_token: 'r2', expires_in: 3600 }), { status: 200 });
      }

      apiCalls++;
      if (headers.get('authorization') === 'Bearer stale-tok') {
        return new Response('unauthorized', { status: 401 });
      }

      return new Response('ok', { status: 200 });
    };

    const hosting = new GitHosting({
      db,
      cipher,
      providers: [confidentialProvider],
      admin: {
        allowUserServers: false,
        servers: [{ id: 'conf-test', provider: 'conf-test', baseUrl: 'https://conf.example', oauth: { clientId: 'cid', clientSecret: 'csec' } }]
      },
      redirect: { kind: 'hub', publicUrl: 'https://hub.example' },
      appName: 'Pengy Test',
      canKeepClientSecrets: true,
      renewals: new Renewals(db),
      pendingStore: createGitOAuthPendingStore(db, cipher),
      fetchFn
    });

    const acc = await hosting.accounts.add('ha-user', {
      serverId: 'conf-test',
      label: 'Conf',
      method: 'oauth',
      secret: 'stale-tok',
      refreshToken: 'r1',
      expiresAt: Date.now() + 3_600_000,
      clientId: 'cid'
    });
    const resolved = (await hosting.directory.get('ha-user', 'conf-test'))!;
    const client = hosting.httpFor('ha-user', resolved, acc);
    const res = await client('https://conf.example/api/items');
    assert.equal(res.status, 200);
    assert.equal(apiCalls, 2, 'retried once after 401');
    assert.equal(authHeadersSeen[0], `Basic ${Buffer.from('cid:csec').toString('base64')}`);
    assert.equal((await hosting.list('ha-user'))[0].needsSignIn, false);
    await hosting.dispose();
  });

  it('completes a Hub PKCE callback on a second replica via the shared pending store', async () => {
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'pkce-tok', refresh_token: 'pkce-ref', expires_in: 3600 }), { status: 200 });
      }

      return new Response(JSON.stringify({ username: 'dana' }), { status: 200, headers: { 'x-oauth-scopes': 'api' } });
    };

    const shared = {
      db,
      cipher,
      providers,
      redirect: { kind: 'hub' as const, publicUrl: 'https://hub.example' },
      appName: 'Pengy Test',
      canKeepClientSecrets: true,
      pendingStore: createGitOAuthPendingStore(db, cipher),
      fetchFn
    };
    const replicaA = new GitHosting(shared);
    const replicaB = new GitHosting(shared);

    const started = await replicaA.startOAuth('dana', { serverId: 'gitlab' });
    assert.equal(started.kind, 'pkce');
    const state = new URL(started.verificationUri!).searchParams.get('state')!;
    const callback = await replicaB.authenticator.finishCallback(new URL(`https://hub.example/oauth/git/callback?code=abc&state=${state}`));
    assert.equal(callback.status, 200);
    const accounts = await replicaA.list('dana');
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].identity, '@dana');
    await replicaA.dispose();
    await replicaB.dispose();
  });
});
