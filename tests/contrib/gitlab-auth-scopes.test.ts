import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase } from '@mempengy/core/domains';
import { GitHosting } from '@mempengy/core/git-hosting/hosting';
import { gitlabProvider } from '@mempengy/features/gitlab/provider';

const cipher = { available: () => true, encrypt: (plain: string) => `enc:${plain}`, decrypt: (text: string) => text.slice(4) };

async function createHosting(fetchFn: typeof fetch) {
  const db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  const hosting = new GitHosting({
    db,
    cipher,
    providers: [gitlabProvider],
    redirect: { kind: 'loopback' },
    appName: 'Pengy Test',
    canKeepClientSecrets: false,
    fetchFn
  });

  return { db, hosting };
}

test('startOAuth rejects DCR client when server omits required api scope and saves no account', async () => {
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    if (url === 'https://gitlab.internal/oauth/register') {
      return new Response(JSON.stringify({ client_id: 'dcr-client-123', scope: 'mcp read_user' }), { status: 201 });
    }

    return new Response('not found', { status: 404 });
  };

  const { db, hosting } = await createHosting(fetchFn);
  try {
    const server = await hosting.addServer('local', { providerId: 'gitlab', baseUrl: 'https://gitlab.internal', label: 'gitlab.internal' });
    const start = await hosting.startOAuth('local', { serverId: server.id });
    assert.equal(start.kind, 'token_required');
    assert.equal((await hosting.list('local')).length, 0);
  } finally {
    await hosting.dispose();
    await db.destroy();
  }
});

test('addAccount rejects GitLab PAT whose x-oauth-scopes header lacks api and read_api', async () => {
  const fetchFn: typeof fetch = async () =>
    new Response(JSON.stringify({ username: 'alice' }), {
      status: 200,
      headers: { 'x-oauth-scopes': 'read_user' }
    });

  const { db, hosting } = await createHosting(fetchFn);
  try {
    const server = await hosting.addServer('local', { providerId: 'gitlab', baseUrl: 'https://gitlab.internal', label: 'gitlab.internal' });
    await assert.rejects(
      hosting.addAccount('local', { serverId: server.id, method: 'token', secret: 'glpat-limited' }),
      /missing the scopes it needs.*read_user/i
    );
  } finally {
    await hosting.dispose();
    await db.destroy();
  }
});

test('addAccount accepts GitLab PAT with read_api scope and records handle and scopes', async () => {
  const fetchFn: typeof fetch = async () =>
    new Response(JSON.stringify({ username: 'alice' }), {
      status: 200,
      headers: { 'x-oauth-scopes': 'read_api read_user' }
    });

  const { db, hosting } = await createHosting(fetchFn);
  try {
    const server = await hosting.addServer('local', { providerId: 'gitlab', baseUrl: 'https://gitlab.internal', label: 'gitlab.internal' });
    const account = await hosting.addAccount('local', { serverId: server.id, method: 'token', secret: 'glpat-ok' });
    assert.equal(account.identity, '@alice');
    assert.equal(account.scopes, 'read_api read_user');
  } finally {
    await hosting.dispose();
    await db.destroy();
  }
});
