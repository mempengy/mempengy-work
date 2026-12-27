/**
 * Models for headless runs (CLI and evals), made by the app's own providers so a run has the same settings a chat has
 * (output cap, context window reported by the provider, image support). Keys come from the environment and stay in memory.
 */
import { ProviderRegistry, type ProviderRegistryOptions } from '../agent/providers/registry';
import type { Settings } from '../settings';
import type { ModelEntry, ProviderId } from '@mempengy/shared/ipc';
import { parseModelRef } from '@mempengy/shared/model-ref';

export const PROVIDER_ENV_KEYS: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GOOGLE_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  opencode: 'OPENCODE_API_KEY',
  'opencode-go': 'OPENCODE_GO_API_KEY'
};

export const HEADLESS_PROVIDERS = [...Object.keys(PROVIDER_ENV_KEYS), 'ollama'];

/** The registry reads a few things from the app's settings; this answers them without a settings file. */
export async function createHeadlessModels(ids: string[], env: NodeJS.ProcessEnv = process.env, options: ProviderRegistryOptions = {}) {
  const models: ModelEntry[] = [];
  const settings = {
    getCredential: (provider: string) => {
      const apiKey = PROVIDER_ENV_KEYS[provider] ? env[PROVIDER_ENV_KEYS[provider]] : undefined;

      return apiKey ? { kind: 'apiKey' as const, apiKey } : undefined;
    },
    variantOf: () => '',
    customProvider: () => undefined,
    ollamaUrl: env.OLLAMA_HOST || 'http://127.0.0.1:11434',
    contextLimits: {},
    public: () => ({ models })
  } as unknown as Settings;
  const registry = new ProviderRegistry(settings, options);
  const providers = new Set<string>();
  for (const id of ids) {
    const provider = parseModelRef(id).provider;
    if (!HEADLESS_PROVIDERS.includes(provider)) {
      throw new Error(`Unknown provider in "${id}" (${HEADLESS_PROVIDERS.join(', ')}).`);
    }

    if (PROVIDER_ENV_KEYS[provider] && !env[PROVIDER_ENV_KEYS[provider]]) {
      throw new Error(`Set ${PROVIDER_ENV_KEYS[provider]} to run ${id}.`);
    }

    providers.add(provider);
  }

  for (const provider of providers) {
    try {
      const listed = await registry.listModels(provider);
      models.push(...listed.map((model) => ({ ...model, provider: provider as ProviderId })));
    } catch (e) {
      console.warn(`Could not list ${provider} models, so their context windows are guesses: ${(e as Error).message}`);
    }
  }

  return {
    resolveModel: (id: string) => registry.resolveModel(id),
    contextLimit: (id: string) => registry.contextLimit(id),
    seesImages: (id: string) => registry.seesImages(id),
    takesImagesInToolResults: (id: string) => registry.takesImagesInToolResults(id)
  };
}

export type HeadlessModels = Awaited<ReturnType<typeof createHeadlessModels>>;
