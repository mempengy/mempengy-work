import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import {
  AnthropicProvider,
  GoogleProvider,
  OllamaProvider,
  OpenAIProvider,
  OpenCodeProvider,
  OpenRouterProvider,
  ProviderRegistry,
  createBuiltinProviders,
  parseContextWindow,
  type ModelProvider
} from '@mempengy/core/agent/providers';
import { Settings, type Cipher } from '@mempengy/core/settings';
import type { ProviderUsage } from '@mempengy/shared/ipc';

/** The part of the LangChain model these tests look into. */
type AnthropicModel = { _getModelInstance: () => Promise<{ maxTokens: number }> };

const plainCipher: Cipher = {
  available: () => true,
  encrypt: (secret) => Buffer.from(secret, 'utf8').toString('base64'),
  decrypt: (encrypted) => Buffer.from(encrypted, 'base64').toString('utf8')
};

function makeSettings(providers = createBuiltinProviders()) {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-providers-test-'));
  const settings = new Settings(dir, plainCipher, undefined, () => providers.map((provider) => provider.meta));

  return { settings, providers };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });
}

test('OpenCode Go parses rolling (5h), weekly, and monthly usage windows from /inference/go/v1/usage', async () => {
  const seen: { url: string; auth: string | null; session: string | null }[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    seen.push({ url, auth: headers.get('authorization'), session: headers.get('x-opencode-session') });

    return jsonResponse({
      usage: {
        rolling: { status: 'ok', percent: 12.5, reset_in_seconds: 3600 },
        weekly: { status: 'ok', percent: 34.0, reset_in_seconds: 259200 },
        monthly: { status: 'rate_limited', percent: 98.4, reset_in_seconds: 1209600 }
      }
    });
  };

  const provider = new OpenCodeProvider('opencode-go');
  assert.equal(provider.meta.supportsUsageLimits, true);
  const usage = await provider.getUsageLimits({ apiKey: 'go-secret', fetch: mockFetch });

  assert.ok(usage);
  assert.equal(usage.providerId, 'opencode-go');
  assert.equal(usage.source, 'api');
  assert.equal(seen[0].url, 'https://opencode.ai/inference/go/v1/usage');
  assert.equal(seen[0].auth, 'Bearer go-secret');
  assert.match(seen[0].session ?? '', /^ses_/);
  assert.equal(usage.windows.length, 3);
  assert.deepEqual(
    usage.windows.map((window) => ({ id: window.id, period: window.period, usedPercent: window.usedPercent, status: window.status })),
    [
      { id: 'rolling', period: '5h', usedPercent: 12.5, status: 'ok' },
      { id: 'weekly', period: 'weekly', usedPercent: 34, status: 'ok' },
      { id: 'monthly', period: 'monthly', usedPercent: 98.4, status: 'rate_limited' }
    ]
  );
  assert.ok(usage.windows[0].resetsAt && usage.windows[0].resetsAt > Date.now());
});

test('OpenRouter parses key credit cap and daily/weekly/monthly spend + model modalities', async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/models')) {
      return jsonResponse({
        // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
        data: [
          {
            id: 'anthropic/claude-sonnet',
            architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] },
            context_length: 200_000
          },
          { id: 'deepseek/r1', architecture: { input_modalities: ['text'] }, context_length: 128_000 }
        ]
      });
    }

    if (url.endsWith('/key')) {
      return jsonResponse({
        // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
        data: { limit: 20, limit_remaining: 12.5, usage: 7.5, usage_daily: 1.5, usage_weekly: 4.0, usage_monthly: 7.5 }
      });
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const provider = new OpenRouterProvider();
  const models = await provider.listModels({ apiKey: 'sk-or-1', fetch: mockFetch });
  assert.equal(models.length, 2);
  assert.deepEqual(models[0].modalities, { input: ['text', 'image', 'pdf'], output: ['text'] });
  assert.equal(models[0].vision, true);
  assert.equal(models[0].contextWindow, 200_000);
  assert.equal(models[1].vision, false);

  const usage = await provider.getUsageLimits({ apiKey: 'sk-or-1', fetch: mockFetch });
  assert.ok(usage);
  assert.equal(usage.windows[0].id, 'credits');
  assert.equal(usage.windows[0].usedPercent, 37.5);
  assert.equal(usage.windows[0].used, 7.5);
  assert.equal(usage.windows[0].limit, 20);
  assert.equal(usage.windows[0].remaining, 12.5);
  assert.deepEqual(
    usage.windows.slice(1).map((window) => window.id),
    ['daily', 'weekly', 'monthly']
  );
});

test('Anthropic and OpenAI capture rate-limit headers from responses and emit usage updates', async () => {
  const emitted: ProviderUsage[] = [];
  const anthropicFetch: typeof fetch = async () =>
    // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
    jsonResponse({ data: [{ id: 'claude-sonnet-4' }] }, 200, {
      'anthropic-ratelimit-tokens-limit': '100000',
      'anthropic-ratelimit-tokens-remaining': '25000',
      'anthropic-ratelimit-tokens-reset': new Date(Date.now() + 30_000).toISOString(),
      'anthropic-ratelimit-requests-limit': '50',
      'anthropic-ratelimit-requests-remaining': '40'
    });

  const anthropic = new AnthropicProvider();
  await anthropic.listModels({ apiKey: 'sk-ant-1', fetch: anthropicFetch, onUsage: (usageEvent) => emitted.push(usageEvent) });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].providerId, 'anthropic');
  assert.equal(emitted[0].source, 'headers');
  assert.equal(emitted[0].windows[0].id, 'tokens');
  assert.equal(emitted[0].windows[0].usedPercent, 75);
  assert.equal(emitted[0].windows[0].used, 75_000);
  assert.equal(emitted[0].windows[1].id, 'requests');
  assert.equal(emitted[0].windows[1].usedPercent, 20);

  const openaiFetch: typeof fetch = async () =>
    // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
    jsonResponse({ data: [{ id: 'gpt-5' }, { id: 'text-embedding-3-large' }] }, 200, {
      'x-ratelimit-limit-tokens': '200000',
      'x-ratelimit-remaining-tokens': '150000',
      'x-ratelimit-reset-tokens': '1m30s'
    });

  const openai = new OpenAIProvider();
  const models = await openai.listModels({ apiKey: 'sk-1', fetch: openaiFetch });
  assert.deepEqual(
    models.map((model) => model.id),
    ['gpt-5']
  );
  const openaiUsage = await openai.getUsageLimits();
  assert.ok(openaiUsage);
  assert.equal(openaiUsage.windows[0].usedPercent, 25);
  assert.ok(openaiUsage.windows[0].resetsAt && openaiUsage.windows[0].resetsAt > Date.now() + 60_000);
});

test('Unsupported providers return null for getUsageLimits', async () => {
  assert.equal(await new GoogleProvider().getUsageLimits(), null);
  assert.equal(await new OllamaProvider().getUsageLimits(), null);
  assert.equal(await new OpenCodeProvider('opencode').getUsageLimits({ apiKey: 'zen-key' }), null);
});

test('ProviderRegistry supports heterogeneous custom providers, TTL caching, metadata, and cache clearing', async () => {
  let calls = 0;
  const twoWindowProvider: ModelProvider = {
    meta: {
      id: 'acme',
      label: 'Acme AI',
      mark: 'Ac',
      auth: [{ kind: 'apiKey', hint: 'acme-…' }],
      isShareable: false,
      supportsToolResultImages: true,
      supportsUsageLimits: true
    },
    async listModels() {
      return [{ id: 'acme-1', modalities: { input: ['text', 'image'] }, vision: true, contextWindow: 100_000 }];
    },
    async createChatModel() {
      return {} as BaseLanguageModel;
    },
    supportsModality(model, _id, modality) {
      return model?.modalities?.input.includes(modality) ?? false;
    },
    getContextWindow(model) {
      return model?.contextWindow ?? 64_000;
    },
    async getUsageLimits() {
      calls++;

      return {
        providerId: 'acme',
        source: 'api',
        updatedAt: Date.now(),
        windows: [
          { id: 'daily', label: 'Daily', period: 'daily', unit: 'tokens', usedPercent: 40, used: 400_000, limit: 1_000_000 },
          { id: 'weekly', label: 'Weekly', period: 'weekly', unit: 'tokens', usedPercent: 15, used: 750_000, limit: 5_000_000 }
        ]
      };
    }
  };

  const { settings } = makeSettings([twoWindowProvider]);
  const registry = new ProviderRegistry(settings, { providers: [twoWindowProvider], usageTtlMs: 60_000 });

  // Provider metadata flows directly into PublicSettings
  assert.equal(settings.public().providers[0].id, 'acme');
  assert.equal(settings.public().providers[0].mark, 'Ac');

  // Disconnected provider returns null usage
  assert.equal(await registry.getUsageLimits('acme'), null);

  // Connect provider & discover models through registry
  settings.setKey('acme', 'acme-secret');
  const entries = await registry.listModels('acme');
  settings.setProviderModels('acme', entries);

  assert.equal(registry.seesImages('acme:acme-1'), true);
  assert.equal(registry.takesImagesInToolResults('acme:acme-1'), true);
  assert.equal(registry.contextLimit('acme:acme-1'), 100_000);

  // First call hits provider; second call hits TTL cache; force bypasses cache
  const first = await registry.getUsageLimits('acme');
  assert.equal(first?.windows.length, 2);
  assert.equal(calls, 1);

  await registry.getUsageLimits('acme');
  assert.equal(calls, 1);

  await registry.getUsageLimits('acme', { force: true });
  assert.equal(calls, 2);

  // Clearing cache causes next call to fetch again
  registry.clearUsageCache('acme');
  await registry.getUsageLimits('acme');
  assert.equal(calls, 3);
});

test('parseContextWindow and per-provider getContextWindow resolve API values, fallbacks, and overrides', async () => {
  assert.equal(parseContextWindow({ context_length: 131_072 }), 131_072);
  assert.equal(parseContextWindow({ top_provider: { context_length: 200_000 } }), 200_000);
  assert.equal(parseContextWindow({ limit: { context: 256_000 } }), 256_000);
  assert.equal(parseContextWindow({ max_input_tokens: 1_000_000 }), 1_000_000);
  assert.equal(parseContextWindow({}), undefined);

  // Provider-specific fallbacks vs API-reported values
  assert.equal(new AnthropicProvider().getContextWindow(undefined), 200_000);
  assert.equal(new AnthropicProvider().getContextWindow({ provider: 'anthropic', id: 'claude-sonnet', contextWindow: 1_000_000 }), 1_000_000);
  assert.equal(new OpenAIProvider().getContextWindow(undefined, 'gpt-5'), 400_000);
  assert.equal(new OpenAIProvider().getContextWindow(undefined, 'o3'), 200_000);
  assert.equal(new OpenAIProvider().getContextWindow(undefined, 'gpt-4o'), 128_000);
  assert.equal(new GoogleProvider().getContextWindow(undefined, 'gemini-2.5-pro'), 1_000_000);
  assert.equal(new OllamaProvider().getContextWindow(undefined), 32_000);
  assert.equal(new OllamaProvider().getContextWindow({ provider: 'ollama', id: 'qwen3', contextWindow: 65_536 }), 65_536);

  // Registry populates contextWindow during listModels and respects user overrides + MIN_LIMIT floor
  const { settings, providers } = makeSettings();
  // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
  const mockFetch: typeof fetch = async () => jsonResponse({ data: [{ id: 'gpt-5' }] });
  const registry = new ProviderRegistry(settings, { providers, fetch: mockFetch });
  settings.setKey('openai', 'sk-test');
  const entries = await registry.listModels('openai');
  assert.equal(entries[0].contextWindow, 400_000);
  settings.setProviderModels('openai', entries);
  assert.equal(registry.contextLimit('openai:gpt-5'), 400_000);

  settings.setContextLimit('openai:gpt-5', 64_000);
  assert.equal(registry.contextLimit('openai:gpt-5'), 64_000);

  settings.setContextLimit('openai:gpt-5', 4_000);
  assert.equal(registry.contextLimit('openai:gpt-5'), 16_000);
});

test('Haiku 5.x gets a real output cap instead of the 4,096 fallback; other models keep the library default', async () => {
  const cap = async (id: string) => {
    const model = (await new AnthropicProvider().createChatModel(id, '', { apiKey: 'sk-ant-1' })) as unknown as AnthropicModel;

    const instance = await model._getModelInstance();

    return instance.maxTokens;
  };

  assert.equal(await cap('claude-haiku-5-5'), 16_384);
  assert.equal(await cap('claude-sonnet-5-5'), 16_384);
  assert.equal(await cap('claude-3-haiku-20240307'), 4096);
});

test('model names are read from each list shape and survive being saved', async () => {
  const answer =
    (body: unknown): typeof fetch =>
    async () =>
      jsonResponse(body);
  const gemini = await new GoogleProvider().listModels({
    apiKey: 'k',
    fetch: answer({ models: [{ name: 'models/gemini-x', displayName: 'Gemini X', supportedGenerationMethods: ['generateContent'] }] })
  });
  assert.deepEqual([gemini[0].id, gemini[0].name], ['gemini-x', 'Gemini X']);

  // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
  const anthropic = await new AnthropicProvider().listModels({ apiKey: 'k', fetch: answer({ data: [{ id: 'claude-x', display_name: 'Claude X' }] }) });
  assert.equal(anthropic[0].name, 'Claude X');

  // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
  const router = await new OpenRouterProvider().listModels({ apiKey: 'k', fetch: answer({ data: [{ id: 'v/m', name: 'Vendor: M' }] }) });
  assert.equal(router[0].name, 'Vendor: M');

  // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
  const zen = await new OpenCodeProvider('opencode').listModels({ apiKey: 'k', fetch: answer({ data: [{ id: 'p', name: 'P' }, { id: 'q' }] }) });
  assert.deepEqual(
    zen.map((model) => model.name),
    ['P', undefined]
  );

  const { settings } = makeSettings([]);
  const acme = settings.addCustomProvider('Acme', 'https://acme.test/v1', 'key');
  settings.setProviderModels(acme.id, zen);
  assert.equal(settings.public().models[0].name, 'P');
});
