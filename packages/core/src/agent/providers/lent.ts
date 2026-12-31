import type { ModelEntry } from '@mempengy/shared/ipc';
import { LENT_PROVIDER_PREFIX, type ModelLend } from '@mempengy/shared/model-lend';
import { AnthropicProvider } from './anthropic';
import { GoogleProvider } from './google';
import { OpenAIProvider } from './openai';
import { OpenCodeProvider } from './opencode';
import { OpenRouterProvider } from './openrouter';
import type { ModelProvider, ProviderRequestContext } from './types';

/** Where each provider a person can lend a key to is reached. A lent key is only ever put on a request to its provider's own origin. */
export const LENT_PROVIDER_ORIGINS: Readonly<Record<string, string>> = {
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com',
  openrouter: 'https://openrouter.ai',
  'opencode-go': 'https://opencode.ai',
  opencode: 'https://opencode.ai'
};

export const LENT_PROVIDER_IDS = Object.keys(LENT_PROVIDER_ORIGINS);

/** The providers' own implementations, for listing their models and building their chat models. The server shares them between users. */
export function createLentSourceProviders(): ModelProvider[] {
  return [
    new OpenAIProvider({ isShared: true }),
    new AnthropicProvider({ isShared: true }),
    new GoogleProvider(),
    new OpenRouterProvider(),
    new OpenCodeProvider('opencode-go'),
    new OpenCodeProvider('opencode')
  ];
}

export const desktopProviderId = (sourceProviderId: string): string => `${LENT_PROVIDER_PREFIX}${sourceProviderId}`;

/** Stands in for the key where a client wants one when the model is built. The real key is put on each request, from the turn that made it. */
const LENT_PLACEHOLDER_KEY = 'lent-for-the-turn';

/** How requests for a lent provider's models are sent, from what the registry would have sent them with. */
export type LentContext = (sourceProviderId: string, context: ProviderRequestContext) => Partial<ProviderRequestContext>;

/** Capabilities Desktop reported for the active chat's lent model, when the server has no model list for it. */
export type LentModelInfo = (fullModelId: string) => Pick<ModelLend, 'modalities' | 'contextWindow'> | undefined;

class DesktopProviderAdapter implements ModelProvider {
  readonly meta;

  constructor(
    private readonly base: ModelProvider,
    private readonly contextOf: LentContext,
    private readonly lentModelOf?: LentModelInfo
  ) {
    this.meta = { ...base.meta, id: desktopProviderId(base.meta.id), source: 'byok' as const, supportsUsageLimits: false };
  }

  /** A server lists no lent models: the person's desktop does, with the key on their own computer. */
  async listModels(): Promise<ModelEntry[]> {
    return [];
  }

  /** Built models are cached and shared between chats, so the key is not read here: each request takes it from the turn that makes it. */
  async createChatModel(modelId: string, variant: string, context: ProviderRequestContext) {
    return this.base.createChatModel(modelId, variant, { ...this.contextOf(this.base.meta.id, context), apiKey: LENT_PLACEHOLDER_KEY });
  }

  supportsModality(...args: Parameters<ModelProvider['supportsModality']>) {
    const [model, modelId, modality] = args;
    if (!model) {
      const lent = this.lentModelOf?.(`${this.meta.id}:${modelId}`);
      if (lent?.modalities?.input) {
        return modality === 'text' || lent.modalities.input.includes(modality);
      }
    }

    return this.base.supportsModality(...args);
  }

  getContextWindow(...args: Parameters<ModelProvider['getContextWindow']>) {
    const [model, modelId] = args;
    if (!model) {
      const lent = this.lentModelOf?.(`${this.meta.id}:${modelId}`);
      if (lent?.contextWindow && lent.contextWindow > 0) {
        return lent.contextWindow;
      }
    }

    return this.base.getContextWindow(...args);
  }

  getUsageLimits() {
    return Promise.resolve(null);
  }

  clearCache() {
    this.base.clearCache?.();
  }
}

/** Each provider a person can lend a key to, under the name its lent models have. */
export function createDesktopProviders(contextOf: LentContext, lentModelOf?: LentModelInfo): { sourceId: string; provider: ModelProvider }[] {
  return createLentSourceProviders().map((base) => ({ sourceId: base.meta.id, provider: new DesktopProviderAdapter(base, contextOf, lentModelOf) }));
}

export interface LentCredential {
  key: string;
  kind: 'apiKey' | 'oauth';
}

/**
 * A `fetch` for a lent provider: it refuses any other destination and puts the credential on the request, read when the request is
 * made. Used to list a provider's models on the desktop and to run a turn on the cloud, so the key is sent the same way in both.
 * `credential` returns nothing when there is no key to use, and `missing` says why that is an error.
 */
export function lentFetch(
  sourceProviderId: string,
  credential: () => LentCredential | undefined,
  missing: () => Error,
  send: typeof fetch = fetch
): typeof fetch {
  const expectedOrigin = LENT_PROVIDER_ORIGINS[sourceProviderId];

  return async (input, init) => {
    const request = new Request(input, init);
    if (!expectedOrigin || new URL(request.url).origin !== expectedOrigin) {
      throw new Error('Invalid provider destination');
    }

    const lent = credential();
    if (!lent) {
      throw missing();
    }

    if (sourceProviderId === 'anthropic' && lent.kind === 'apiKey') {
      request.headers.set('x-api-key', lent.key);
    } else {
      request.headers.set('authorization', `Bearer ${lent.key}`);
    }

    const response = await send(request, { redirect: 'error' });
    if (!response.ok) {
      return Response.json({ error: { message: 'Personal model request failed' } }, { status: response.status });
    }

    return response;
  };
}
