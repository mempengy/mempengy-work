import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContainerModels } from '@mempengy/core/container/runtime/models';
import { gatewayUrl } from '@mempengy/core/container/protocol';
import { runAsOwner } from '@mempengy/core/ownership';
import { runAsUser } from '@mempengy/server/identity';
import { loadManagedModels, type ManagedModelsOptions } from '@mempengy/server/managed-models';
import { createRedactingLogger } from '@mempengy/hub-sdk/context';
import { joinContainer, listen, startControlPlane } from '../support/control-plane';
import { fieldOf } from '../support/field';

const silentLogger = createRedactingLogger(() => undefined);

async function loadFromYaml(yamlContent: string, options: ManagedModelsOptions = {}, extraFiles: Record<string, string> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'pengy-auto-managed-'));
  try {
    for (const [name, content] of Object.entries(extraFiles)) {
      await writeFile(join(directory, name), content);
    }

    await writeFile(join(directory, 'providers.yaml'), yamlContent);

    return await loadManagedModels(join(directory, 'providers.yaml'), { logger: silentLogger, ...options });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('autoPopulateModels validates config combinations strictly', async () => {
  const emptyFetch: typeof fetch = async () => Response.json([]);

  await assert.rejects(
    loadFromYaml(
      `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    autoPopulateModels: "yes"
`,
      { fetch: emptyFetch }
    ),
    /Invalid autoPopulateModels/
  );

  await assert.rejects(
    loadFromYaml(
      `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    allowedModels:
      - gpt-4o
    models:
      - { id: gpt, model: gpt-4o, name: GPT }
`,
      { fetch: emptyFetch }
    ),
    /cannot set allowedModels without autoPopulateModels/
  );

  await assert.rejects(
    loadFromYaml(
      `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    autoPopulateModels: true
    models:
      - { name: Missing Key }
`,
      { fetch: emptyFetch }
    ),
    /Model override must specify id or model/
  );

  await assert.rejects(
    loadFromYaml(
      `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    autoPopulateModels: true
    models:
      - { id: a, model: same-model }
      - { id: b, model: same-model }
`,
      { fetch: emptyFetch }
    ),
    /Duplicate model override/
  );

  await assert.rejects(
    loadFromYaml(
      `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
`,
      { fetch: emptyFetch }
    ),
    /Provider must have models/
  );
});

test('autoPopulateModels discovers models, applies allowedModels and per-model overrides, and enforces authorizers', async () => {
  const seenRequests: { url: string; headers: Headers; redirect?: RequestRedirect }[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    seenRequests.push({ url: request.url, headers: request.headers, redirect: init?.redirect });

    return Response.json({
      // oxlint-disable-next-line id-denylist -- OpenAI /models response envelope uses `data`
      data: [
        {
          id: 'openai/gpt-4o',
          display_name: 'GPT-4o',
          context_window: 128000,
          capabilities: { input_modalities: ['text', 'image'], reasoning: { effort: ['high', 'low'] } }
        },
        {
          id: 'o3-mini',
          name: 'O3 Mini',
          context_length: 200000
        },
        {
          id: 'internal-only',
          name: 'Internal Only'
        },
        {
          id: 'denied-by-authorizer',
          name: 'Denied'
        }
      ]
    });
  };

  const [provider] = await loadFromYaml(
    `version: 1
modelAuthorizers:
  company:
    module: ./authorizer.mjs
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    headers:
      X-Proxy-Key: secret-static-key
    authorizer: company
    autoPopulateModels: true
    allowedModels:
      - openai/gpt-4o
      - o3-mini
      - denied-by-authorizer
    models:
      - id: fast-gpt
        model: openai/gpt-4o
        name: Company GPT-4o
      - id: o3-mini
        contextWindow: 64000
        capabilities:
          tools: false
`,
    { fetch: mockFetch },
    {
      'authorizer.mjs': `export default () => ({
        authorize: async ({ model }) =>
          model.upstreamModel === 'denied-by-authorizer'
            ? { allowed: false, cacheTtlSeconds: 0 }
            : { allowed: true, headers: { Authorization: 'Bearer user-token' }, cacheTtlSeconds: 0 }
      });`
    }
  );

  assert.equal(provider.isAutoPopulated, true);
  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0].url, 'https://models.example.org/v1/models');
  assert.equal(seenRequests[0].headers.get('x-proxy-key'), 'secret-static-key');
  assert.equal(seenRequests[0].redirect, 'error');

  const alice = { issuer: 'test', id: 'alice', sessionGeneration: '1', claims: {} };
  const listed = await runAsUser(alice, () => provider.listModels());
  assert.deepEqual(listed, [
    {
      id: 'o3-mini',
      name: 'O3 Mini',
      contextWindow: 64000
    },
    {
      id: 'fast-gpt',
      name: 'Company GPT-4o',
      contextWindow: 128000,
      variants: ['low', 'high'],
      vision: true,
      modalities: { input: ['text', 'image'] }
    }
  ]);

  const admitted = await runAsUser(alice, () => provider.admit('openai/gpt-4o', true));
  assert.equal(admitted.modelId, 'fast-gpt');
  assert.equal(admitted.headers.authorization, 'Bearer user-token');
  assert.equal(admitted.headers['x-proxy-key'], 'secret-static-key');

  await assert.rejects(
    runAsUser(alice, () => provider.admit('o3-mini', true)),
    /does not support tools/
  );
  await assert.rejects(
    runAsUser(alice, () => provider.admit('internal-only', false)),
    /Unknown managed model/
  );
  await assert.rejects(
    runAsUser(alice, () => provider.admit('denied-by-authorizer', false)),
    /Model access denied/
  );
});

test('autoPopulateModels caches within TTL, refreshes on expiry, survives startup outage, and degrades gracefully on refresh failure', async () => {
  let clock = 10_000;
  let fetchCount = 0;
  let mode: 'fail' | 'v1' | 'v2' = 'fail';

  const mockFetch: typeof fetch = async () => {
    fetchCount++;
    if (mode === 'fail') {
      return new Response('secret upstream stack trace', { status: 503 });
    }

    if (mode === 'v1') {
      return Response.json([{ id: 'model-v1', name: 'Model V1' }]);
    }

    return Response.json([{ id: 'model-v2', name: 'Model V2' }]);
  };

  // Startup warm-up fails but does not crash loadManagedModels.
  const [provider] = await loadFromYaml(
    `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    autoPopulateModels: true
`,
    { fetch: mockFetch, now: () => clock, modelsCacheTtlSeconds: 60 }
  );
  assert.equal(fetchCount, 1);

  // While upstream is still failing, listModels degrades to [] and admit fails closed without leaking upstream body.
  assert.deepEqual(await provider.listModels(), []);
  assert.equal(fetchCount, 2);
  await assert.rejects(
    () => provider.admit('model-v1', false),
    (error: Error) => {
      assert.match(error.message, /model discovery failed/);
      assert.ok(!error.message.includes('secret upstream stack trace'));

      return true;
    }
  );
  assert.equal(fetchCount, 3);

  // Upstream recovers: discovery populates and caches for 60s.
  mode = 'v1';
  const firstList = await provider.listModels();
  assert.deepEqual(
    firstList.map((entry) => entry.id),
    ['model-v1']
  );
  assert.equal(fetchCount, 4);

  clock += 30_000;
  assert.deepEqual(
    (await provider.listModels()).map((entry) => entry.id),
    ['model-v1']
  );
  assert.equal(fetchCount, 4);

  // After TTL expires, if upstream fails transiently, listModels falls back to stale cache.
  clock += 40_000;
  mode = 'fail';
  assert.deepEqual(
    (await provider.listModels()).map((entry) => entry.id),
    ['model-v1']
  );
  assert.equal(fetchCount, 5);

  // Once upstream returns v2, cache updates; clearCache forces immediate re-fetch.
  mode = 'v2';
  assert.deepEqual(
    (await provider.listModels()).map((entry) => entry.id),
    ['model-v2']
  );
  assert.equal(fetchCount, 6);

  provider.clearCache();
  assert.deepEqual(
    (await provider.listModels()).map((entry) => entry.id),
    ['model-v2']
  );
  assert.equal(fetchCount, 7);
});

test('auto-populated managed provider works end-to-end across container proxy and gateway admission', async () => {
  const vendorCalls: { url: string; method: string; headers: IncomingMessage['headers']; body: string }[] = [];
  let isModelAdded = false;
  const vendor = await listen((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk) => (body += chunk));
    incoming.on('end', () => {
      vendorCalls.push({ url: incoming.url!, method: incoming.method!, headers: incoming.headers, body });
      response.writeHead(200, { 'content-type': 'application/json' });
      if (incoming.url === '/v1/models') {
        const entries = [{ id: 'initial-model', name: 'Initial' }, ...(isModelAdded ? [{ id: 'later-model', name: 'Later' }] : [])];
        // oxlint-disable-next-line id-denylist -- OpenAI /models response envelope uses `data`
        response.end(JSON.stringify({ data: entries }));

        return;
      }

      response.end('{"usage":{"prompt_tokens":3,"completion_tokens":5}}');
    });
  });

  let clock = 1_000;
  const providers = await loadFromYaml(
    `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: ${vendor.url}/v1
    headers:
      X-Static-Key: static-123
    autoPopulateModels: true
    models:
      - id: alias-initial
        model: initial-model
`,
    { now: () => clock, modelsCacheTtlSeconds: 10 }
  );

  // Container runtime proxy gets boot-time snapshot (only initial-model) with isAutoPopulated: true.
  const containerProviders = createContainerModels([
    {
      id: 'company',
      isConnected: false,
      origins: [new URL(vendor.url).origin],
      managed: {
        label: 'Company',
        baseUrl: `${vendor.url}/v1`,
        models: [...providers[0].upstreamModels],
        isAutoPopulated: true
      }
    }
  ]);
  const proxy = containerProviders.find((entry) => entry.meta.id === 'company')!;
  assert.ok(proxy);
  // Creating a chat model for a model discovered after container boot succeeds in the container proxy.
  const laterModel = await proxy.createChatModel('later-model', '', { apiKey: '' });
  assert.ok(laterModel);
  // Heuristics work on auto-populated models even without explicit modalities metadata.
  assert.equal(proxy.supportsModality(undefined, 'gpt-4o', 'image'), true);

  // Control-plane gateway enforces discovery catalog admission.
  const plane = await startControlPlane('auto-managed', { managedProviders: providers });
  const alice = await joinContainer(plane, 'alice');
  const ask = async (model: string) => {
    const { pathname } = new URL(gatewayUrl(plane.url, 'provider', 'company', `${vendor.url}/v1/chat/completions`));
    const answer = await alice.request(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: alice.headers.authorization },
      body: JSON.stringify({ model, messages: [] })
    });

    return { status: answer.status, text: await answer.text() };
  };

  assert.equal(await fieldOf(ask('initial-model'), 'status'), 200);
  assert.equal(await fieldOf(ask('later-model'), 'status'), 403);

  // Once upstream adds later-model and the TTL expires, gateway admits it automatically.
  isModelAdded = true;
  clock += 20_000;
  assert.equal(await fieldOf(ask('later-model'), 'status'), 200);
  assert.equal(await fieldOf(ask('still-unknown'), 'status'), 403);

  const usageRows = await runAsOwner('alice', () => plane.appDb.selectFrom('token_usage').selectAll().execute());
  assert.deepEqual(
    usageRows.map((row) => [row.provider, row.model]),
    [
      ['company', 'alias-initial'],
      ['company', 'later-model']
    ]
  );
});
