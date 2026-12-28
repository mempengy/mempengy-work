import { AnthropicProvider } from '@mempengy/core/agent/providers/anthropic';
import { GoogleProvider } from '@mempengy/core/agent/providers/google';
import { OpenAIProvider } from '@mempengy/core/agent/providers/openai';
import { OpenCodeProvider } from '@mempengy/core/agent/providers/opencode';
import { OpenRouterProvider } from '@mempengy/core/agent/providers/openrouter';
import type { ModelProvider, ProviderRequestContext } from '@mempengy/core/agent/providers/types';
import type { ModelEntry, PublicSettings, SettingsPatch } from '@mempengy/shared/ipc';
import { parseModelRef } from '@mempengy/shared/model-ref';
import { debugKeySharing, shortId } from '@mempengy/core/debug-key-sharing';
import { getUser } from './identity';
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

export interface KeySession {
  sourceProviderId: string;
  key: string;
  authKind: 'apiKey' | 'oauth';
  models: ModelEntry[];
}

class DesktopProviderAdapter implements ModelProvider {
  readonly meta;
  private readonly providerId: string;
  private readonly sourceProviderId: string;

  constructor(
    private readonly base: ModelProvider,
    private readonly resolveSession: (sourceProviderId: string) => KeySession | undefined,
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

  async createChatModel(modelId: string, variant: string, context: ProviderRequestContext) {
    const session = this.resolveSession(this.sourceProviderId);
    if (!session?.models.some((model) => model.id === modelId)) {
      throw new Error(EXPIRED_MESSAGE);
    }

    return this.base.createChatModel(modelId, variant, {
      apiKey: session.key,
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

/** A session owns its shared keys and temporary model choice. Cached chat models resolve the key anew on each request. */
export class DesktopKeys {
  private readonly adapters: Map<string, DesktopProviderAdapter>;

  constructor(
    private readonly send: typeof fetch = fetch,
    private readonly store: KeyStore<KeySession> = new InMemoryKeyStore<KeySession>()
  ) {
    this.adapters = new Map();
    for (const provider of createUnderlyingProviders()) {
      const adapter = new DesktopProviderAdapter(
        provider,
        (sourceId) => this.store.getEntry(getUser().sessionGeneration, sourceId),
        (sourceId) => this.makeRequest(sourceId)
      );
      this.adapters.set(provider.meta.id, adapter);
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

  async connect(key: string, sourceProviderId = 'openai', authKind: 'apiKey' | 'oauth' = 'apiKey') {
    const adapter = this.adapters.get(sourceProviderId);
    if (!adapter) {
      throw new Error('This provider cannot be shared yet.');
    }

    const generation = getUser().sessionGeneration;
    const entry: KeySession = { sourceProviderId, key, authKind, models: [] };
    this.store.setEntry(generation, sourceProviderId, entry);
    debugKeySharing('key lent', { session: shortId(generation), user: getUser().id, provider: sourceProviderId, authKind });
    try {
      const models = await adapter.listModels({ apiKey: key, fetch: this.makeRequest(sourceProviderId) });
      if (this.store.getEntry(generation, sourceProviderId) !== entry) {
        throw new Error(EXPIRED_MESSAGE);
      }

      entry.models = models;
      debugKeySharing('models listed for the lent key', { session: shortId(generation), provider: sourceProviderId, models: models.length });
    } catch {
      debugKeySharing('the lent key was refused or the session ended while models were listed', { session: shortId(generation), provider: sourceProviderId });
      if (this.store.getEntry(generation, sourceProviderId) === entry) {
        this.store.deleteEntry(generation, sourceProviderId);
      }

      throw new Error('Could not connect your API key. Check your desktop settings.');
    }
  }

  remove(session: string, reason = 'session ended') {
    debugKeySharing('lent keys and chosen model dropped', { session: shortId(session), reason });
    this.store.removeSession(session);
  }

  clearCache() {
    this.store.clear();
    for (const adapter of this.adapters.values()) {
      adapter.clearCache();
    }
  }

  private lastLoggedSelection = new Map<string, string>();

  get selected() {
    const generation = getUser().sessionGeneration;
    const selected = this.store.getSelected(generation);
    const seen = selected ?? 'none';
    if (this.lastLoggedSelection.get(generation) !== seen) {
      this.lastLoggedSelection.set(generation, seen);
      debugKeySharing('chosen model read for a run', { session: shortId(generation), user: getUser().id, selected: seen });
    }

    return selected;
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

  /** A model runs on a shared key when the provider its reference names is one of these adapters, whose `source` says so. */
  private isDesktopModel(modelRef: string) {
    const { provider } = parseModelRef(modelRef);

    return [...this.adapters.values()].some((adapter) => adapter.meta.id === provider && adapter.meta.source === 'byok');
  }

  setVariant(modelRef: string, variant: string): boolean {
    if (!this.isDesktopModel(modelRef)) {
      return false;
    }

    const generation = getUser().sessionGeneration;
    const model = this.findSessionModel(generation, modelRef);
    if (!model) {
      throw new Error(EXPIRED_MESSAGE);
    }

    if (variant && !model.variants?.includes(variant)) {
      throw new Error(`Model "${modelRef}" does not support variant "${variant}".`);
    }

    const next = { ...(this.store.getVariants(generation) ?? {}) };
    if (variant) {
      next[modelRef] = variant;
    } else {
      delete next[modelRef];
    }

    this.store.setVariants(generation, next);

    return true;
  }

  selectVariant(modelRef: string, variant: string): boolean {
    if (!this.isDesktopModel(modelRef)) {
      const generation = getUser().sessionGeneration;
      this.store.deleteSelected(generation);

      return false;
    }

    this.setVariant(modelRef, variant);
    this.store.setSelected(getUser().sessionGeneration, modelRef);

    return true;
  }

  select(patch: SettingsPatch) {
    if (!patch.activeModel) {
      return false;
    }

    const generation = getUser().sessionGeneration;
    if (!this.isDesktopModel(patch.activeModel)) {
      this.store.deleteSelected(generation);

      return false;
    }

    if (!this.findSessionModel(generation, patch.activeModel)) {
      debugKeySharing('chosen model refused: the session holds no such lent model', { session: shortId(generation), model: patch.activeModel });
      throw new Error(EXPIRED_MESSAGE);
    }

    this.store.setSelected(generation, patch.activeModel);
    debugKeySharing('model chosen', { session: shortId(generation), model: patch.activeModel });

    return true;
  }

  publicSettings(settings: PublicSettings): PublicSettings {
    const generation = getUser().sessionGeneration;
    const activeDesktopIds = new Set<string>();
    const extraModels: ModelEntry[] = [];
    for (const entry of this.store.entriesFor(generation)) {
      if (entry.models.length > 0) {
        activeDesktopIds.add(desktopProviderId(entry.sourceProviderId));
        extraModels.push(...entry.models);
      }
    }

    const selected = this.store.getSelected(generation);
    const sessionVariants = this.store.getVariants(generation);

    return {
      ...settings,
      providers: settings.providers.filter((provider) => provider.source !== 'byok' || activeDesktopIds.has(provider.id)),
      models: [...settings.models, ...extraModels],
      activeModel: selected ?? settings.activeModel,
      activeVariants: sessionVariants ? { ...settings.activeVariants, ...sessionVariants } : settings.activeVariants,
      orchestrator: selected ? { ...settings.orchestrator, isOn: false } : settings.orchestrator
    };
  }

  createChatModel(modelId: string, variant: string, context: ProviderRequestContext, sourceProviderId = 'openai') {
    const adapter = this.adapters.get(sourceProviderId);
    if (!adapter) {
      throw new Error(EXPIRED_MESSAGE);
    }

    return adapter.createChatModel(modelId, variant, context);
  }

  private makeRequest(sourceProviderId: string): typeof fetch {
    const expectedOrigin = DESKTOP_PROVIDER_ORIGINS[sourceProviderId];

    return async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).origin !== expectedOrigin) {
        throw new Error('Invalid provider destination');
      }

      const session = this.store.getEntry(getUser().sessionGeneration, sourceProviderId);
      if (!session) {
        throw new Error(EXPIRED_MESSAGE);
      }

      if (sourceProviderId === 'anthropic' && session.authKind === 'apiKey') {
        request.headers.set('x-api-key', session.key);
      } else {
        request.headers.set('authorization', `Bearer ${session.key}`);
      }

      const response = await this.send(request, { redirect: 'error' });
      if (!response.ok) {
        return Response.json({ error: { message: 'Personal model request failed' } }, { status: response.status });
      }

      return response;
    };
  }
}
