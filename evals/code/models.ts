/**
 * Models for the eval runner, made by the app's own providers, so a run has the settings a chat has (the output cap, the context
 * window the provider reports). Keys come from the environment and stay in memory.
 */
import { ProviderRegistry, type ProviderRegistryOptions } from '../../src/main/agent/providers/registry';
import type { Settings } from '../../src/main/settings';
import type { ModelEntry, ProviderId } from '../../src/shared/ipc';
import { parseModelRef } from '../../src/shared/model-ref';

const ENV_KEY: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GOOGLE_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  opencode: 'OPENCODE_API_KEY',
  'opencode-go': 'OPENCODE_GO_API_KEY'
};
const PROVIDERS = [...Object.keys(ENV_KEY), 'ollama'];

/** The registry reads a few things from the app's settings; this answers them without a settings file. */
export async function appModels(ids: string[], env: NodeJS.ProcessEnv = process.env, options: ProviderRegistryOptions = {}) {
  const models: ModelEntry[] = [];
  const settings = {
    getCredential: (provider: string) => {
      const apiKey = ENV_KEY[provider] ? env[ENV_KEY[provider]] : undefined;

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
    if (!PROVIDERS.includes(provider)) {
      throw new Error(`Unknown provider in "${id}" (${PROVIDERS.join(', ')}).`);
    }

    if (ENV_KEY[provider] && !env[ENV_KEY[provider]]) {
      throw new Error(`Set ${ENV_KEY[provider]} to run ${id}.`);
    }

    providers.add(provider);
  }

  // The app knows each model's window from the provider's list, so ask for it here too. Listing costs nothing.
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

export type AppModels = Awaited<ReturnType<typeof appModels>>;
