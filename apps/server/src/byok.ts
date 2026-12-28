import { createLentSourceProviders, lentFetch } from '@mempengy/core/agent/providers/lent';
import type { ModelProvider, ProviderRequestContext } from '@mempengy/core/agent/providers/types';
import type { ModelEntry, PublicSettings, SettingsPatch } from '@mempengy/shared/ipc';
import { parseModelRef } from '@mempengy/shared/model-ref';
import { parseLentModels } from '@mempengy/shared/model-lend';
import { debugKeySharing, shortId } from '@mempengy/core/debug-key-sharing';
import { getCurrentThreadId } from '@mempengy/core/agent/providers/thread-context';
import { getUser } from './identity';
import { NO_LENT_KEY, type TurnKeys } from './turn-keys';
import { InMemoryKeyStore, type KeyStore } from './state/key-store';

const EXPIRED_MESSAGE = 'Reconnect your desktop API key in the model picker and send your message again.';

export function desktopProviderId(sourceProviderId: string): string {
  return `desktop-${sourceProviderId}`;
}

/** What the server knows of a provider a person lent a key to: the models their desktop listed. Never the key, which only lives with a turn (`TurnKeys`). */
export interface LentProvider {
  sourceProviderId: string;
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

  /** The models come from the person's desktop and are kept per session, not asked of the provider. */
  async listModels(): Promise<ModelEntry[]> {
    return [];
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
    for (const provider of createLentSourceProviders()) {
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

  /**
   * Keeps the models a person's desktop listed for a provider they lend, so the picker can show them. The desktop lists them with the
   * key on their own computer; no key reaches the cloud here.
   */
  accept(sourceProviderId: string, models: unknown) {
    const adapter = this.adapters.get(sourceProviderId);
    if (!adapter) {
      throw new Error('This provider cannot be shared yet.');
    }

    const generation = getUser().sessionGeneration;
    const listed = parseLentModels(models, adapter.meta.id).map((model) => ({ ...model, source: 'byok' as const }));
    this.store.setEntry(generation, sourceProviderId, { sourceProviderId, models: listed });
    debugKeySharing('models offered by the desktop', { session: shortId(generation), user: getUser().id, provider: sourceProviderId, models: listed.length });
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
    return lentFetch(
      sourceProviderId,
      () => this.turnKeys.keyOf(getCurrentThreadId(), sourceProviderId),
      () => {
        debugKeySharing('request refused: the turn holds no key for this provider', { provider: sourceProviderId, threadId: getCurrentThreadId() });

        return new Error(NO_LENT_KEY);
      },
      this.send
    );
  }
}
