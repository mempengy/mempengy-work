import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createNetServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodePlatform } from '@mempengy/core/platform';
import { storageRegistry } from '@mempengy/core/storage';
import { bootCore } from '@mempengy/server/boot-core';
import { startHttpServer, type RunningHttpServer } from '@mempengy/server/http-server';
import { parseHubConfig } from '@mempengy/server/hub/config';
import { createHubAuth } from '@mempengy/server/hub/registry';
import type { RpcResponse } from '@mempengy/shared/transport';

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

describe('two users on one Hub', () => {
  let directory = '';
  let server: RunningHttpServer;
  let shutdown: () => Promise<void>;
  let base = '';
  const sessions: Record<string, string> = {};

  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'pengy-tenancy-'));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    process.env.TENANT_ALICE_TOKEN = 'alice-access-token-1234';
    process.env.TENANT_BOB_TOKEN = 'bob-access-token-123456';
    const config = parseHubConfig(
      `version: 1
publicUrl: ${base}
authenticators:
  alice:
    module: '@mempengy/authenticator-token'
    options: { token: { env: TENANT_ALICE_TOKEN } }
  bob:
    module: '@mempengy/authenticator-token'
    options: { token: { env: TENANT_BOB_TOKEN } }
`,
      directory
    );
    const { platform, events } = createNodePlatform({ appVersion: 'test' });
    const core = await bootCore({ dataDir: join(directory, 'data'), platform, events, blobs: storageRegistry.createLazyBlobStore('memory:') });
    shutdown = () => core.shutdown();
    server = await startHttpServer(
      {
        handlers: core.handlers,
        events,
        blobs: core.blobs,
        handleFrameRequest: core.handleFrameRequest,
        locateWorkspaceFile: core.locateWorkspaceFile,
        createHub: (auth) => createHubAuth({ config, auth, sessionKey: 'tenancy-key' })
      },
      port,
      '127.0.0.1'
    );
    for (const [name, token] of [
      ['alice', process.env.TENANT_ALICE_TOKEN],
      ['bob', process.env.TENANT_BOB_TOKEN]
    ] as const) {
      const response = await fetch(`${base}/auth/${name}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token })
      });
      const body = (await response.json()) as { token: string };
      sessions[name] = body.token;
    }
  });

  after(async () => {
    await server.close();
    await shutdown();
    await rm(directory, { recursive: true, force: true });
  });

  const rpc = async (user: string, channel: string, args: unknown[] = []): Promise<RpcResponse> => {
    const response = await fetch(`${base}/api/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sessions[user]}`, 'x-pengy-client-id': `${user}-client` },
      body: JSON.stringify({ channel, args })
    });

    return (await response.json()) as RpcResponse;
  };

  const ok = async <Result>(user: string, channel: string, args: unknown[] = []): Promise<Result> => {
    const body = await rpc(user, channel, args);
    assert.equal(body.ok, true, `${user} ${channel}: ${body.ok ? '' : body.error}`);

    return body.result as Result;
  };

  it('keeps each user’s workspaces, projects and chats to themselves', async () => {
    const created = await ok<{ createdId: string }>('alice', 'workspaces:create', ['Alice workspace']);
    const project = await ok<{ id?: string }>('alice', 'projects:create', [created.createdId, 'Secret project', 'private instructions']);
    void project;
    const threadId = await ok<string | { id: string }>('alice', 'threads:create', ['Alice private chat']);
    const id = typeof threadId === 'string' ? threadId : threadId.id;

    const aliceThreads = await ok<{ id: string }[]>('alice', 'threads:list');
    assert.ok(aliceThreads.some((thread) => thread.id === id));

    const bobThreads = await ok<{ id: string }[]>('bob', 'threads:list');
    assert.ok(!bobThreads.some((thread) => thread.id === id), 'bob does not see alice’s chat in the list');
    assert.doesNotMatch(JSON.stringify(await ok('bob', 'workspaces:list')), /Alice workspace|Secret project|private instructions/);
    assert.doesNotMatch(JSON.stringify(await ok('bob', 'threads:titles', ['Alice', 'any'])), /Alice private chat/);

    // Acting on her chat by its id fails or finds nothing; it never changes her data.
    await rpc('bob', 'threads:rename', [id, 'Hacked by bob']);
    await rpc('bob', 'threads:delete', [id]);
    const after = await ok<{ id: string; title: string }[]>('alice', 'threads:list');
    const hers = after.find((thread) => thread.id === id);
    assert.equal(hers?.title, 'Alice private chat');
    assert.doesNotMatch(JSON.stringify(await ok('alice', 'workspaces:list')), /Hacked/);
  });

  it('gives a user an empty Hub, not the local user’s data', async () => {
    const bobWorkspaces = JSON.stringify(await ok('bob', 'workspaces:list'));
    assert.doesNotMatch(bobWorkspaces, /Alice/);
  });
});
