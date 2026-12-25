import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewAuthManager, type CodeReviewSettings } from '../../contrib/code-review/server/auth';
import { GitLabProvider } from '../../contrib/code-review/server/gitlab-provider';

function createFixture(fetchFn: typeof fetch) {
  let settings: CodeReviewSettings | undefined;
  const secrets = new Map<string, string>();
  const pushes: Array<{ channel: string; payload: unknown }> = [];

  const auth = new ReviewAuthManager(
    {
      settings: {
        read: <T>(fallback: T): T => (settings ? (structuredClone(settings) as T) : fallback),
        write: (next) => {
          settings = structuredClone(next as CodeReviewSettings);
        }
      },
      secrets: {
        get: (key) => secrets.get(key),
        set: (key, value) => {
          secrets.set(key, value);
        },
        remove: (key) => {
          secrets.delete(key);
        },
        has: (key) => secrets.has(key)
      },
      openExternal: () => {},
      push: (_contract, channel, payload) => {
        pushes.push({ channel, payload });

        return pushes.length;
      }
    },
    fetchFn
  );

  return { auth, secrets, pushes };
}

test('startGitLabSignIn rejects DCR client when server omits api scope and does not cache clientId', async () => {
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

  const { auth } = createFixture(fetchFn);
  auth.saveGitLabServer({ baseUrl: 'https://gitlab.internal', label: 'gitlab.internal' });

  const start = await auth.startGitLabSignIn('gitlab.internal');
  assert.equal(start.kind, 'pat_required');
  assert.match(start.reason ?? '', /did not grant the required api scope/i);
  assert.match(start.reason ?? '', /mcp read_user/);
  assert.equal(auth.getGitLabServer('gitlab.internal')?.clientId, undefined);
});

test('signInGitLabWithToken rejects PAT whose x-oauth-scopes header lacks api and read_api', async () => {
  const fetchFn: typeof fetch = async () =>
    new Response(JSON.stringify({ username: 'alice' }), {
      status: 200,
      headers: { 'x-oauth-scopes': 'read_user' }
    });

  const { auth } = createFixture(fetchFn);
  auth.saveGitLabServer({ baseUrl: 'https://gitlab.internal', label: 'gitlab.internal' });

  await assert.rejects(
    () => auth.signInGitLabWithToken('gitlab.internal', 'glpat-limited'),
    /missing required API scopes.*read_user/i
  );
  assert.equal(auth.getGitLabCredential('gitlab.internal'), null);
});

test('GitLabProvider marks server needsReauth and explains missing scopes on 403 insufficient_scope', async () => {
  const fetchFn: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        error: 'insufficient_scope',
        error_description: 'The request requires higher privileges than provided by the access token.',
        scope: 'ai_workflows api read_api'
      }),
      { status: 403, headers: { 'Content-Type': 'application/json' } }
    );

  const { auth, secrets } = createFixture(fetchFn);
  auth.saveGitLabServer({ baseUrl: 'https://gitlab.internal', label: 'gitlab.internal' });
  secrets.set('gitlab:gitlab.internal:oauth', JSON.stringify({ accessToken: 'tok-123', account: '@alice', authMethod: 'oauth' }));

  const provider = new GitLabProvider(auth, fetchFn);
  await assert.rejects(
    () => provider.listMergeRequests({ serverId: 'gitlab.internal', project: 'group/repo', filter: 'assigned' }),
    /missing required API scopes/i
  );

  assert.equal(auth.getGitLabCredential('gitlab.internal')?.needsReauth, true);
});
