import { AnthropicProvider } from '@mempengy/core/agent/providers/anthropic';
import { GoogleProvider } from '@mempengy/core/agent/providers/google';
import { OpenAIProvider } from '@mempengy/core/agent/providers/openai';
import { OpenCodeProvider } from '@mempengy/core/agent/providers/opencode';
import { OpenRouterProvider } from '@mempengy/core/agent/providers/openrouter';
import type { ModelProvider, ProviderRequestContext } from '@mempengy/core/agent/providers/types';
import type { ModelEntry, PublicSettings, SettingsPatch } from '@mempengy/shared/ipc';
import { parseModelRef } from '@mempengy/shared/model-ref';
import { getUser } from './identity';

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

interface KeySession {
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
  private readonly sessions = new Map<string, Map<string, KeySession>>();
  private readonly selectedBySession = new Map<string, string>();
  private readonly variantsBySession = new Map<string, Record<string, string>>();
  private readonly adapters: Map<string, DesktopProviderAdapter>;

  constructor(private readonly send: typeof fetch = fetch) {
    this.adapters = new Map();
    for (const provider of createUnderlyingProviders()) {
      const adapter = new DesktopProviderAdapter(
        provider,
        (sourceId) => this.sessions.get(getUser().sessionGeneration)?.get(sourceId),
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
    let sessionMap = this.sessions.get(generation);
    if (!sessionMap) {
      sessionMap = new Map();
      this.sessions.set(generation, sessionMap);
    }

    const entry: KeySession = { sourceProviderId, key, authKind, models: [] };
    sessionMap.set(sourceProviderId, entry);
    try {
      const models = await adapter.listModels({ apiKey: key, fetch: this.makeRequest(sourceProviderId) });
      if (this.sessions.get(generation)?.get(sourceProviderId) !== entry) {
        throw new Error(EXPIRED_MESSAGE);
      }

      entry.models = models;
    } catch {
      if (this.sessions.get(generation)?.get(sourceProviderId) === entry) {
        sessionMap.delete(sourceProviderId);
      }

      throw new Error('Could not connect your API key. Check your desktop settings.');
    }
  }

  remove(session: string) {
    this.sessions.delete(session);
    this.selectedBySession.delete(session);
    this.variantsBySession.delete(session);
  }

  clearCache() {
    this.sessions.clear();
    this.selectedBySession.clear();
    this.variantsBySession.clear();
    for (const adapter of this.adapters.values()) {
      adapter.clearCache();
    }
  }

  get selected() {
    return this.selectedBySession.get(getUser().sessionGeneration);
  }

  private findSessionModel(generation: string, modelRef: string): ModelEntry | undefined {
    const sessionMap = this.sessions.get(generation);
    if (!sessionMap) {
      return undefined;
    }

    for (const entry of sessionMap.values()) {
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

    const next = { ...(this.variantsBySession.get(generation) ?? {}) };
    if (variant) {
      next[modelRef] = variant;
    } else {
      delete next[modelRef];
    }

    this.variantsBySession.set(generation, next);

    return true;
  }

  selectVariant(modelRef: string, variant: string): boolean {
    if (!this.isDesktopModel(modelRef)) {
      const generation = getUser().sessionGeneration;
      this.selectedBySession.delete(generation);

      return false;
    }

    this.setVariant(modelRef, variant);
    this.selectedBySession.set(getUser().sessionGeneration, modelRef);

    return true;
  }

  select(patch: SettingsPatch) {
    if (!patch.activeModel) {
      return false;
    }

    const generation = getUser().sessionGeneration;
    if (!this.isDesktopModel(patch.activeModel)) {
      this.selectedBySession.delete(generation);

      return false;
    }

    if (!this.findSessionModel(generation, patch.activeModel)) {
      throw new Error(EXPIRED_MESSAGE);
    }

    this.selectedBySession.set(generation, patch.activeModel);

    return true;
  }

  publicSettings(settings: PublicSettings): PublicSettings {
    const generation = getUser().sessionGeneration;
    const sessionMap = this.sessions.get(generation);
    const activeDesktopIds = new Set<string>();
    const extraModels: ModelEntry[] = [];
    if (sessionMap) {
      for (const entry of sessionMap.values()) {
        if (entry.models.length > 0) {
          activeDesktopIds.add(desktopProviderId(entry.sourceProviderId));
          extraModels.push(...entry.models);
        }
      }
    }

    const selected = this.selectedBySession.get(generation);
    const sessionVariants = this.variantsBySession.get(generation);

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

      const session = this.sessions.get(getUser().sessionGeneration)?.get(sourceProviderId);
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
