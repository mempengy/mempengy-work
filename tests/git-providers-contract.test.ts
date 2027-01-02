// Contract test for every registered git provider, plus an end-to-end proof that a one-folder fixture provider
// (`tests/fixtures/git-providers/forge/`) works for sign-in, clone auth, and review without touching any other file.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase } from '@mempengy/core/domains';
import { defineGitProvider, type GitServer } from '@mempengy/core/git-hosting/contract';
import { createFeatureGitHosting } from '@mempengy/core/git-hosting/feature-port';
import { GitHosting } from '@mempengy/core/git-hosting/hosting';
import { existsSync, readFileSync } from 'node:fs';
import { mainFeatures } from '@mempengy/features/main';
import { fromRoot } from './support/repo-paths';
import { forgeProvider } from './fixtures/git-providers/forge/provider';

const mainProviders = mainFeatures.flatMap((feature) => feature.gitProviders ?? []);

const sampleServerOf = (provider: (typeof mainProviders)[number]): GitServer => {
  const pub = provider.publicServers[0];
  if (pub) {
    const parsed = new URL(pub.baseUrl);

    return { id: pub.id, providerId: provider.id, baseUrl: pub.baseUrl, host: parsed.hostname.toLowerCase(), label: pub.label, origin: 'public' };
  }

  return {
    id: `${provider.id}-sample`,
    providerId: provider.id,
    baseUrl: `https://${provider.id}.example.com`,
    host: `${provider.id}.example.com`,
    label: provider.id,
    origin: 'user'
  };
};

describe('registered git providers satisfy the shared contract', () => {
  it('every main provider has a matching renderer view and passes defineGitProvider', () => {
    assert.ok(mainProviders.length >= 3, 'expected github, gitlab, and plain-git');
    for (const provider of mainProviders) {
      defineGitProvider(provider);
      const rendererFile = fromRoot(`packages/features/src/${provider.id}/renderer.ts`);
      assert.ok(existsSync(rendererFile), `missing renderer.ts for git provider "${provider.id}"`);
      assert.match(readFileSync(rendererFile, 'utf8'), /gitProviders\s*:/, `renderer.ts for "${provider.id}" must contribute gitProviders`);
      assert.ok(provider.auth.methods.length > 0, `provider "${provider.id}" must declare at least one auth method`);

      const server = sampleServerOf(provider);
      const help = provider.auth.setupHelp(server);
      assert.ok(help.tokenUrl.startsWith('https://'), `provider "${provider.id}" tokenUrl must be HTTPS`);
      assert.ok(help.appRegistrationUrl.startsWith('https://'), `provider "${provider.id}" appRegistrationUrl must be HTTPS`);

      const repoUrl = provider.remotes.repoUrl(server, 'acme/app');
      const cloneUrl = provider.remotes.cloneUrl(server, 'acme/app');
      assert.ok(repoUrl.includes('acme/app'), `provider "${provider.id}" repoUrl must contain slug`);
      assert.ok(cloneUrl.endsWith('.git'), `provider "${provider.id}" cloneUrl must end with .git`);

      if (provider.review) {
        assert.ok(provider.review.filters.length > 0, `provider "${provider.id}" review must declare at least one filter`);
      }
    }
  });
});

describe('one-folder fixture provider proof (forge)', () => {
  it('signs in, produces clone auth, matches remotes, and loads a change request end-to-end', async () => {
    const db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
    const cipher = { available: () => true, encrypt: (plain: string) => `enc:${plain}`, decrypt: (text: string) => text.slice(4) };
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer forge-secret');
      if (url === 'https://forge.example/api/me') {
        return new Response(JSON.stringify({ handle: '@forge-alice' }), { status: 200 });
      }

      if (url === 'https://forge.example/api/repos/acme/app/crs/7') {
        return new Response(
          JSON.stringify({
            title: 'CR #7 · Plugged in',
            description: 'Works from one folder',
            url: 'https://forge.example/acme/app/cr/7',
            state: 'open',
            baseRef: 'main',
            headRef: 'feat/forge',
            diffRefs: { baseSha: 'a'.repeat(40), startSha: 'a'.repeat(40), headSha: 'b'.repeat(40) },
            headFetchRef: 'refs/cr/7/head',
            files: [],
            threads: []
          }),
          { status: 200 }
        );
      }

      return new Response('not found', { status: 404 });
    };

    const hosting = new GitHosting({
      db,
      cipher,
      providers: [forgeProvider],
      redirect: { kind: 'loopback' },
      appName: 'Pengy Test',
      canKeepClientSecrets: false,
      fetchFn
    });

    try {
      const account = await hosting.addAccount('alice', { serverId: 'forge', method: 'token', secret: 'forge-secret' });
      assert.equal(account.identity, '@forge-alice');

      const secret = await hosting.use('alice', account.id);
      assert.deepEqual(secret, { username: 'forge-token', secret: 'forge-secret' });
      assert.equal(
        hosting.authorizationFor(account, '/acme/app.git/info/refs', secret!),
        `Basic ${Buffer.from('forge-token:forge-secret').toString('base64')}`
      );
      assert.equal(hosting.authorizationFor(account, '/api/repos', secret!), 'Bearer forge-secret');

      const port = createFeatureGitHosting(hosting.sourceFor('alice', async () => ({ env: {}, release: () => undefined })));
      assert.deepEqual(await port.matchRemote('git@forge.example:acme/app.git'), { serverId: 'forge', slug: 'acme/app' });
      const parsed = await port.parseChangeRequestUrl('https://forge.example/acme/app/cr/7');
      assert.deepEqual(parsed, { serverId: 'forge', slug: 'acme/app', number: 7 });

      const api = await port.review('forge');
      assert.ok(api);
      const loaded = await api.loadChangeRequest(parsed!);
      assert.equal(loaded.title, 'CR #7 · Plugged in');
      assert.equal(loaded.state, 'open');
    } finally {
      await hosting.dispose();
      await db.destroy();
    }
  });
});
