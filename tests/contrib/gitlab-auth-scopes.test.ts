import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFeatureGitAuth, GitAuthService } from '@mempengy/core/git-auth';
import type { GitCredential, GitCredentials } from '@mempengy/core/git-credentials';
import { DEFAULT_EGRESS_POLICY } from '@mempengy/core/git-egress/egress';
import { ReviewAuthManager, type CodeReviewSettings } from '@mempengy/features/code-review/server/auth';
import { GitLabProvider } from '@mempengy/features/code-review/server/gitlab-provider';

function createMemoryGitCredentials() {
  const rows = new Map<string, { credential: GitCredential; secret: string; refreshToken: string; expiresAt: number | null }>();
  let resolver: ((ownerId: string, credentialId: string) => Promise<{ username: string; secret: string } | null>) | undefined;
  let seq = 1;

  const credentials = {
    canStore: () => true,
    setSecretResolver: (next: typeof resolver) => {
      resolver = next;
    },
    list: async () => [...rows.values()].map((entry) => ({ ...entry.credential })),
    get: async (_ownerId: string, id: string) => {
      const found = rows.get(id);

      return found ? { ...found.credential } : null;
    },
    getDecrypted: async (_ownerId: string, id: string) => {
      const found = rows.get(id);

      return found ? { ...found, credential: { ...found.credential } } : null;
    },
    add: async (_ownerId: string, input: Parameters<GitCredentials['add']>[1]) => {
      const id = `cred-${seq++}`;
      const credential: GitCredential = {
        id,
        label: input.label,
        kind: input.kind,
        authMethod: input.authMethod ?? 'pat',
        host: input.host,
        baseUrl: input.baseUrl ?? '',
        pathPrefix: input.pathPrefix ?? '',
        username: input.username ?? '',
        account: input.account ?? '',
        scopes: input.scopes ?? '',
        ...(input.clientId ? { clientId: input.clientId } : {}),
        isAutoApproved: !!input.isAutoApproved,
        needsSignIn: false,
        createdAt: Date.now()
      };
      rows.set(id, { credential, secret: input.secret, refreshToken: input.refreshToken ?? '', expiresAt: input.expiresAt ?? null });

      return { ...credential };
    },
    update: async (_ownerId: string, id: string, patch: Parameters<GitCredentials['update']>[2]) => {
      const found = rows.get(id);
      if (!found) {
        return null;
      }

      if (patch.secret !== undefined) {
        found.secret = patch.secret;
        found.credential.needsSignIn = false;
      }

      if (patch.needsSignIn !== undefined) {
        found.credential.needsSignIn = patch.needsSignIn;
      }

      if (patch.account !== undefined) {
        found.credential.account = patch.account;
      }

      return { ...found.credential };
    },
    markNeedsSignIn: async (_ownerId: string, id: string) => {
      const found = rows.get(id);
      if (found) {
        found.credential.needsSignIn = true;
      }
    },
    find: async (_ownerId: string, host: string) =>
      [...rows.values()].map((entry) => entry.credential).find((credential) => credential.host === host && !credential.needsSignIn) ?? null,
    use: async (ownerId: string, id: string) => {
      if (resolver) {
        return resolver(ownerId, id);
      }

      const found = rows.get(id);

      return found ? { username: 'oauth2', secret: found.secret } : null;
    }
  };

  return credentials as unknown as GitCredentials;
}

function createFixture(fetchFn: typeof fetch) {
  let settings: CodeReviewSettings | undefined;
  const credentials = createMemoryGitCredentials();
  const gitAuthService = new GitAuthService({
    credentials,
    policy: DEFAULT_EGRESS_POLICY,
    openExternal: () => {},
    pushFlowEvent: () => {},
    pushChanged: () => {},
    changed: async () => {},
    fetchFn
  });
  const gitAuth = createFeatureGitAuth('local', credentials, gitAuthService);
  const auth = new ReviewAuthManager({
    settings: {
      read: <T>(fallback: T): T => (settings ? (structuredClone(settings) as T) : fallback),
      write: (next) => {
        settings = structuredClone(next as CodeReviewSettings);
      }
    },
    gitAuth
  });

  return { auth, credentials, gitAuthService };
}

test('startOAuth rejects DCR client when server omits api scope and does not save credential', async () => {
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/.well-known/oauth-authorization-server')) {
      return new Response(JSON.stringify({ registration_endpoint: 'https://gitlab.internal/oauth/register' }), { status: 200 });
    }

    if (url === 'https://gitlab.internal/oauth/register') {
      return new Response(JSON.stringify({ client_id: 'dcr-client-123', scope: 'mcp read_user' }), { status: 201 });
    }

    return new Response('not found', { status: 404 });
  };

  const { gitAuthService, credentials } = createFixture(fetchFn);
  const start = await gitAuthService.startOAuth('local', {
    kind: 'gitlab',
    host: 'gitlab.internal',
    baseUrl: 'https://gitlab.internal',
    label: 'gitlab.internal'
  });
  assert.equal(start.kind, 'pat_required');
  assert.match(start.reason ?? '', /did not grant the required api scope/i);
  assert.match(start.reason ?? '', /mcp read_user/);
  assert.equal((await credentials.list('local')).length, 0);
});

test('verifyRawToken rejects GitLab PAT whose x-oauth-scopes header lacks api and read_api', async () => {
  const fetchFn: typeof fetch = async () =>
    new Response(JSON.stringify({ username: 'alice' }), {
      status: 200,
      headers: { 'x-oauth-scopes': 'read_user' }
    });

  const { gitAuthService } = createFixture(fetchFn);
  const verified = await gitAuthService.verifyRawToken('gitlab', 'gitlab.internal', 'https://gitlab.internal', 'glpat-limited');
  assert.equal(verified.isValid, false);
  assert.match(verified.error ?? '', /missing required API scopes.*read_user/i);
});

test('GitLabProvider marks credential needsSignIn and explains missing scopes on 403 insufficient_scope', async () => {
  const fetchFn: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        error: 'insufficient_scope',
        error_description: 'The request requires higher privileges than provided by the access token.',
        scope: 'ai_workflows api read_api'
      }),
      { status: 403, headers: { 'Content-Type': 'application/json' } }
    );

  const { auth, credentials } = createFixture(fetchFn);
  await auth.saveGitLabServer({ baseUrl: 'https://gitlab.internal', label: 'gitlab.internal' });
  await credentials.add('local', {
    label: 'gitlab.internal',
    kind: 'gitlab',
    authMethod: 'oauth',
    host: 'gitlab.internal',
    baseUrl: 'https://gitlab.internal',
    secret: 'tok-123',
    account: '@alice'
  });

  const provider = new GitLabProvider(auth, fetchFn);
  await assert.rejects(
    () => provider.listMergeRequests({ serverId: 'gitlab.internal', project: 'group/repo', filter: 'assigned' }),
    /missing required API scopes/i
  );

  assert.equal((await auth.getGitLabCredential('gitlab.internal'))?.needsSignIn, true);
});
