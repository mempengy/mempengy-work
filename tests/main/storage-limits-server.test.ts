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

describe('a Hub that limits what each user may store', () => {
  let directory = '';
  let server: RunningHttpServer;
  let shutdown: () => Promise<void>;
  let base = '';
  const sessions: Record<string, string> = {};

  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'pengy-limits-'));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    process.env.TENANT_ALICE_TOKEN = 'alice-access-token-1234';
    process.env.TENANT_BOB_TOKEN = 'bob-access-token-123456';
    const config = parseHubConfig(
      `version: 1
publicUrl: ${base}
storage:
  quota: 1KB
  maxUpload: 600B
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
    const core = await bootCore({
      dataDir: join(directory, 'data'),
      platform,
      events,
      blobs: storageRegistry.createLazyBlobStore('memory:'),
      storageLimits: config.storage
    });
    shutdown = () => core.shutdown();
    server = await startHttpServer(
      {
        handlers: core.handlers,
        events,
        blobs: core.blobs,
        storageLimits: config.storage,
        handleFrameRequest: core.handleFrameRequest,
        locateWorkspaceFile: core.locateWorkspaceFile,
        createHub: (auth) => createHubAuth({ config, auth, sessionKey: 'limits-key' })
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

  const upload = async (user: string, size: number) => {
    const response = await fetch(`${base}/api/blobs`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${sessions[user]}` },
      body: new Uint8Array(size)
    });

    return { status: response.status, body: (await response.json()) as { ok: boolean; blobKey?: string; error?: string; code?: string } };
  };

  it('refuses a file over the largest upload with a message and a code', async () => {
    const refused = await upload('alice', 601);
    assert.equal(refused.status, 413);
    assert.equal(refused.body.code, 'upload_too_large');
    assert.match(refused.body.error ?? '', /largest the server accepts is 600 B/);
  });

  it('refuses a save that would pass the quota, for that user only', async () => {
    const first = await upload('alice', 600);
    assert.equal(first.status, 201);
    const refused = await upload('alice', 500);
    assert.equal(refused.status, 507);
    assert.equal(refused.body.code, 'quota_exceeded');
    assert.match(refused.body.error ?? '', /using 600 B of 1 KB/);
    const bobs = await upload('bob', 500);
    assert.equal(bobs.status, 201, 'bob has his own quota');
  });

  it('shows each user what they have stored in the data readout', async () => {
    const usage = async (user: string) => {
      const response = await fetch(`${base}/api/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${sessions[user]}`, 'x-pengy-client-id': `${user}-client` },
        body: JSON.stringify({ channel: 'data:usage', args: [] })
      });
      const body = (await response.json()) as { ok: true; result: { storage?: { usedBytes: number; quotaBytes: number; maxUploadBytes: number } } };

      return body.result.storage;
    };

    assert.deepEqual(await usage('alice'), { usedBytes: 600, quotaBytes: 1024, maxUploadBytes: 600 });
    assert.deepEqual(await usage('bob'), { usedBytes: 500, quotaBytes: 1024, maxUploadBytes: 600 });
  });

  it('measures only what a user stored, not the whole server', async () => {
    const response = await fetch(`${base}/api/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sessions.alice}`, 'x-pengy-client-id': 'alice-client' },
      body: JSON.stringify({ channel: 'data:usage', args: [] })
    });
    const { result } = (await response.json()) as { result: { history: number; workspaces: number } };

    assert.deepEqual({ history: result.history, workspaces: result.workspaces }, { history: 600, workspaces: 0 });
  });

  it('keeps one user’s upload from another, by its key', async () => {
    const { body } = await upload('alice', 10);
    const download = (user: string) => fetch(`${base}/api/blobs/${body.blobKey}`, { headers: { authorization: `Bearer ${sessions[user]}` } });
    const [asAlice, asBob] = await Promise.all([download('alice'), download('bob')]);
    assert.equal(asAlice.status, 200);
    assert.equal(asBob.status, 404, 'a leaked key opens nothing');
  });
});
