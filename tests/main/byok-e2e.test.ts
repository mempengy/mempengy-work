import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootCore } from '@mempengy/server/boot-core';
import { startHttpServer } from '@mempengy/server/http-server';
import { createNodePlatform } from '@mempengy/core/platform';
import { OpenAIProvider } from '@mempengy/core/agent/providers/openai';
import { RemoteManager } from '@mempengy/core/remote/manager';
import { RemoteHosts } from '@mempengy/core/remote/hosts';
import { SecretStore } from '@mempengy/core/settings/secrets';
import { TurnRecorder } from '@mempengy/core/turn-recorder';

/** Stands in for the provider: it takes the request and never answers, so the turn stays running until it is stopped. */
function holdProviderRequests() {
  const realFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== 'https://api.openai.com') {
      return realFetch(input, init);
    }

    return new Promise<Response>((_resolve, reject) => {
      if (request.signal.aborted) {
        reject(request.signal.reason);

        return;
      }

      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
    });
  });
}

/** Waits for the stopped run to read as ended. What it changed is still being recorded then. */
async function waitForRunToEnd(readSnapshot: () => Promise<unknown>): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const snapshot = (await readSnapshot()) as { state: { status: string } };
    if (snapshot.state.status !== 'running') {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error('The run did not end');
}

it('a message sent from a desktop with a lent model reaches the real engine with that model, not "No model yet"', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-e2e-'));
  const { platform, events } = createNodePlatform({ appVersion: 'test' });
  // Before the server starts, which keeps the `fetch` it finds.
  holdProviderRequests();
  const turnRecordings = mock.method(TurnRecorder.prototype, 'end');
  const core = await bootCore({ dataDir: join(dir, 'data'), platform, events, allowByok: true });
  const server = await startHttpServer({
    token: 'private-credential',
    handlers: core.handlers,
    events,
    blobs: core.blobs,
    desktopKeys: core.desktopKeys,
    allowByokHttp: true,
    host: { name: 'Cloud', mode: 'server', auth: 'token', version: '1', capabilities: core.capabilities }
  });
  mock.method(OpenAIProvider.prototype, 'listModels', async () => [{ id: 'gpt-5', name: 'GPT-5' }]);
  let manager: RemoteManager | undefined;
  try {
    const cipher = {
      available: () => true,
      encrypt: (value: string) => Buffer.from(value).toString('base64'),
      decrypt: (value: string) => Buffer.from(value, 'base64').toString()
    };
    const hosts = new RemoteHosts(join(dir, 'hosts.json'), new SecretStore(join(dir, 'secrets.json'), cipher));
    const place = hosts.add(
      server.url,
      { name: 'Cloud', auth: 'token', mode: 'server', version: '1', capabilities: ['byok', 'byokHttp'] },
      'private-credential'
    );
    manager = new RemoteManager(
      hosts,
      () => undefined,
      () => undefined
    );
    manager.setLocalKeys(() => ({ key: 'sk-local', kind: 'apiKey' }));
    await manager.shareKey(place.id, 'openai');
    const shown = (await manager.invokeScoped(place.id, 'settings:get', [])) as { models: { provider: string; id: string }[] };
    assert.ok(shown.models.some((model) => model.provider === 'desktop-openai'));
    await manager.invokeScoped(place.id, 'settings:update', [{ activeModel: 'desktop-openai:gpt-5' }]);
    const thread = (await manager.invokeScoped(place.id, 'threads:create', ['t'])) as { id: string };
    const threadId = thread.id;
    const outcome = await manager.invokeScoped(place.id, 'chat:submit', [threadId, 'hello', []]);
    const snapshot = JSON.stringify(await manager.invokeScoped(place.id, 'chat:snapshot', [threadId]));

    assert.equal(outcome, 'sent');
    assert.match(snapshot, /"kind":"user","text":"hello"/, 'the message is in the chat');
    assert.match(snapshot, /"status":"running"/, 'and the turn runs on the lent model');
    assert.doesNotMatch(snapshot, /No model yet/);

    const cloud = manager;
    await cloud.invokeScoped(place.id, 'agent:stop', [threadId]);
    await waitForRunToEnd(() => cloud.invokeScoped(place.id, 'chat:snapshot', [threadId]));
    // Shutting the server down does not wait for this, and it writes to the database and the folder that are about to go.
    await Promise.all(turnRecordings.mock.calls.map((call) => call.result));
  } finally {
    // The app's connection to the server reconnects for as long as it is open, which would keep the test running for ever.
    manager?.close();
    await server.close();
    await core.shutdown();
    mock.restoreAll();
    rmSync(dir, { recursive: true, force: true });
  }
});
