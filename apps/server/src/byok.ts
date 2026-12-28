import { AnthropicProvider } from '@mempengy/core/agent/providers/anthropic';
import { GoogleProvider } from '@mempengy/core/agent/providers/google';
import { OpenAIProvider } from '@mempengy/core/agent/providers/openai';
import { OpenCodeProvider } from '@mempengy/core/agent/providers/opencode';
import { OpenRouterProvider } from '@mempengy/core/agent/providers/openrouter';
import type { ModelProvider, ProviderRequestContext } from '@mempengy/core/agent/providers/types';
import type { ModelEntry, PublicSettings, SettingsPatch } from '@mempengy/shared/ipc';
import { parseModelRef } from '@mempengy/shared/model-ref';
import { debugKeySharing, shortId } from '@mempengy/core/debug-key-sharing';
import { getCurrentThreadId } from '@mempengy/core/agent/providers/thread-context';
import { getUser } from './identity';
import { NO_LENT_KEY, type TurnKeys } from './turn-keys';
import { InMemoryKeyStore, type KeyStore } from './state/key-store';

const EXPIRED_MESSAGE = 'Reconnect your desktop API key in the model picker and send your message again.';

const DESKTOP_PROVIDER_ORIGINS: Record<string, string> = {
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com',
  openrouter: 'https://openrouter.ai',
  'opencode-go': 'https://opencode.ai',
  opencode: 'https://opencode.ai'
};

export const SHAREABLE_PROVIDER_IDS = Object.keys(DESKTOP_PROVIDER_ORIGINS);

export function desktopProviderId(sourceProviderId: string): string {
  return `desktop-${sourceProviderId}`;
}

function createUnderlyingProviders(): ModelProvider[] {
  return [
    new OpenAIProvider(),
    new AnthropicProvider(),
    new GoogleProvider(),
    new OpenRouterProvider(),
    new OpenCodeProvider('opencode-go'),
    new OpenCodeProvider('opencode')
  ];
}

/** What the server knows of a provider a person lent a key to: the models it listed. Never the key, which only lives with a turn (`TurnKeys`). */
export interface LentProvider {
  sourceProviderId: string;
  authKind: 'apiKey' | 'oauth';
  models: ModelEntry[];
}

/** Stands in for the key where a client wants one when the model is built. The real key is put on each request, from the turn that made it. */
const LENT_PLACEHOLDER_KEY = 'lent-for-the-turn';

class DesktopProviderAdapter implements ModelProvider {
  readonly meta;
  private readonly providerId: string;
  private readonly sourceProviderId: string;

  constructor(
    private readonly base: ModelProvider,
    private readonly makeFetch: (sourceProviderId: string) => typeof fetch
  ) {
    this.sourceProviderId = base.meta.id;
    this.providerId = desktopProviderId(this.sourceProviderId);
    this.meta = {
      ...base.meta,
      id: this.providerId,
      source: 'byok' as const,
      supportsUsageLimits: false
    };
  }

  async listModels(context?: ProviderRequestContext): Promise<ModelEntry[]> {
    if (!context?.apiKey) {
      return [];
    }

    const models = await this.base.listModels(context);

    return models.map((model) => ({ ...model, provider: this.providerId, source: 'byok' as const }));
  }

  /** Built models are cached and shared between chats, so the key is not read here: each request takes it from the turn that makes it. */
  async createChatModel(modelId: string, variant: string, context: ProviderRequestContext) {
    return this.base.createChatModel(modelId, variant, {
      apiKey: LENT_PLACEHOLDER_KEY,
      fetch: this.makeFetch(this.sourceProviderId),
      callbacks: context.callbacks
    });
  }

  supportsModality(...args: Parameters<ModelProvider['supportsModality']>) {
    return this.base.supportsModality(...args);
  }

  getContextWindow(...args: Parameters<ModelProvider['getContextWindow']>) {
    return this.base.getContextWindow(...args);
  }

  getUsageLimits() {
    return Promise.resolve(null);
  }

  clearCache() {
    this.base.clearCache?.();
  }
}

/**
 * The providers a session lent a key to, and the models they offer, so the picker can list them. The key itself is not kept: it is read
 * once to list the models, then dropped. A turn brings its own (`TurnKeys`), and each request takes it from there.
 */
export class DesktopKeys {
  private readonly adapters: Map<string, DesktopProviderAdapter>;

  constructor(
    private readonly turnKeys: TurnKeys,
    private readonly send: typeof fetch = fetch,
    private readonly store: KeyStore<LentProvider> = new InMemoryKeyStore<LentProvider>()
  ) {
    this.adapters = new Map();
    for (const provider of createUnderlyingProviders()) {
      this.adapters.set(provider.meta.id, new DesktopProviderAdapter(provider, (sourceId) => this.turnFetch(sourceId)));
    }
  }

  /** All BYOK wrapper providers to register with the server's ProviderRegistry. */
  get providers(): ModelProvider[] {
    return [...this.adapters.values()];
  }

  /** Backwards-compatible default adapter for OpenAI callers/tests. */
  get meta() {
    return this.adapters.get('openai')!.meta;
  }

  /** Lists the provider's models with the key, and remembers the list for this session. The key is not kept. */
  async connect(key: string, sourceProviderId = 'openai', authKind: 'apiKey' | 'oauth' = 'apiKey') {
    const adapter = this.adapters.get(sourceProviderId);
    if (!adapter) {
      throw new Error('This provider cannot be shared yet.');
    }

    const generation = getUser().sessionGeneration;
    debugKeySharing('key offered to list models', { session: shortId(generation), user: getUser().id, provider: sourceProviderId, authKind });
    try {
      const models = await adapter.listModels({ apiKey: key, fetch: this.makeRequest(sourceProviderId, () => ({ key, kind: authKind })) });
      this.store.setEntry(generation, sourceProviderId, { sourceProviderId, authKind, models });
      debugKeySharing('models listed for the offered key', { session: shortId(generation), provider: sourceProviderId, models: models.length });
    } catch {
      debugKeySharing('the offered key was refused while models were listed', { session: shortId(generation), provider: sourceProviderId });

      throw new Error('Could not connect your API key. Check your desktop settings.');
    }
  }

  remove(session: string, reason = 'session ended') {
    debugKeySharing('lent providers dropped', { session: shortId(session), reason });
    this.store.removeSession(session);
  }

  clearCache() {
    this.store.clear();
    for (const adapter of this.adapters.values()) {
      adapter.clearCache();
    }
  }

  /** Whether a model is one lent from a person's own provider, by the provider its reference names. */
  isDesktopModel(modelRef: string) {
    const { provider } = parseModelRef(modelRef);

    return [...this.adapters.values()].some((adapter) => adapter.meta.id === provider && adapter.meta.source === 'byok');
  }

  private findSessionModel(generation: string, modelRef: string): ModelEntry | undefined {
    for (const entry of this.store.entriesFor(generation)) {
      const prefix = desktopProviderId(entry.sourceProviderId);
      const found = entry.models.find((model) => `${prefix}:${model.id}` === modelRef);
      if (found) {
        return found;
      }
    }

    return undefined;
  }

  /** A lent model the session listed, or a refusal that tells the person to lend their key again. */
  private requireSessionModel(modelRef: string): ModelEntry {
    const model = this.findSessionModel(getUser().sessionGeneration, modelRef);
    if (!model) {
      debugKeySharing('model refused: the session lists no such lent model', { session: shortId(getUser().sessionGeneration), model: modelRef });

      throw new Error(EXPIRED_MESSAGE);
    }

    return model;
  }

  /**
   * A choice of a lent model is the app's to keep, and goes with each message (`RpcRequest.lend`): the cloud only checks that it exists.
   * True when the model is lent, so the stored settings are left as they are.
   */
  select(patch: SettingsPatch): boolean {
    if (!patch.activeModel || !this.isDesktopModel(patch.activeModel)) {
      return false;
    }

    this.requireSessionModel(patch.activeModel);

    return true;
  }

  /** As `select`, for a variant of a lent model. */
  setVariant(modelRef: string, variant: string): boolean {
    if (!this.isDesktopModel(modelRef)) {
      return false;
    }

    const model = this.requireSessionModel(modelRef);
    if (variant && !model.variants?.includes(variant)) {
      throw new Error(`Model "${modelRef}" does not support variant "${variant}".`);
    }

    return true;
  }

  /** As `select`, for a model and its variant together. */
  selectVariant(modelRef: string, variant: string): boolean {
    return this.setVariant(modelRef, variant);
  }

  /** The settings with the lent providers' models in them, for the picker. Which model is chosen is the app's to say. */
  publicSettings(settings: PublicSettings): PublicSettings {
    const activeDesktopIds = new Set<string>();
    const extraModels: ModelEntry[] = [];
    for (const entry of this.store.entriesFor(getUser().sessionGeneration)) {
      if (entry.models.length > 0) {
        activeDesktopIds.add(desktopProviderId(entry.sourceProviderId));
        extraModels.push(...entry.models);
      }
    }

    return {
      ...settings,
      providers: settings.providers.filter((provider) => provider.source !== 'byok' || activeDesktopIds.has(provider.id)),
      models: [...settings.models, ...extraModels]
    };
  }

  /** What a request of the running turn sends the provider: its destination checked, the key of the chat it is made for on it. */
  turnFetch(sourceProviderId: string): typeof fetch {
    return this.makeRequest(sourceProviderId, () => this.turnKeys.keyOf(getCurrentThreadId(), sourceProviderId));
  }

  private makeRequest(sourceProviderId: string, credential: () => { key: string; kind: 'apiKey' | 'oauth' } | undefined): typeof fetch {
    const expectedOrigin = DESKTOP_PROVIDER_ORIGINS[sourceProviderId];

    return async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).origin !== expectedOrigin) {
        throw new Error('Invalid provider destination');
      }

      const lent = credential();
      if (!lent) {
        debugKeySharing('request refused: the turn holds no key for this provider', { provider: sourceProviderId, threadId: getCurrentThreadId() });

        throw new Error(NO_LENT_KEY);
      }

      if (sourceProviderId === 'anthropic' && lent.kind === 'apiKey') {
        request.headers.set('x-api-key', lent.key);
      } else {
        request.headers.set('authorization', `Bearer ${lent.key}`);
      }

      const response = await this.send(request, { redirect: 'error' });
      if (!response.ok) {
        return Response.json({ error: { message: 'Personal model request failed' } }, { status: response.status });
      }

      return response;
    };
  }
}
