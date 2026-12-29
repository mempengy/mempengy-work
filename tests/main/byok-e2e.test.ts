import { FakeListChatModel } from '@langchain/core/utils/testing';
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

it('a message sent from a desktop with a lent model reaches the real engine with that model, not "No model yet"', async (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-e2e-'));
  const { platform, events } = createNodePlatform({ appVersion: 'test' });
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
  mock.method(OpenAIProvider.prototype, 'createChatModel', async () => new FakeListChatModel({ responses: ['Hello'] }));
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
    const manager = new RemoteManager(
      hosts,
      () => undefined,
      () => undefined
    );
    context.after(() => manager.close());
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
    for (let attempt = 0; attempt < 100; attempt++) {
      const current = JSON.stringify(await manager.invokeScoped(place.id, 'chat:snapshot', [threadId]));
      if (!current.includes('"status":"running"')) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    mock.restoreAll();
    await server.close();
    await core.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});
