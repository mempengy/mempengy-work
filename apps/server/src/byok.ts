import { createDesktopProviders, lentFetch } from '@mempengy/core/agent/providers/lent';
import type { ModelProvider } from '@mempengy/core/agent/providers/types';
import type { PublicSettings, SettingsPatch } from '@mempengy/shared/ipc';
import { parseModelRef } from '@mempengy/shared/model-ref';
import { debugKeySharing } from '@mempengy/core/debug-key-sharing';
import { getCurrentThreadId } from '@mempengy/core/agent/providers/thread-context';
import { NO_LENT_KEY, type TurnKeys } from './turn-keys';

export { desktopProviderId } from '@mempengy/core/agent/providers/lent';

/**
 * The providers a person can lend a key to. The cloud keeps no key and no list of models: the desktop lists the models itself and shows
 * them in its picker, and each call that uses one carries the key (`TurnKeys`), which each request takes from the turn that makes it.
 */
export class DesktopKeys {
  private readonly adapters: Map<string, ModelProvider>;

  constructor(
    private readonly turnKeys: TurnKeys,
    private readonly send: typeof fetch = fetch
  ) {
    const providers = createDesktopProviders(
      (sourceId, { callbacks }) => ({ fetch: this.turnFetch(sourceId), callbacks }),
      (fullModelId) => {
        const lend = this.turnKeys.lendOf(getCurrentThreadId());

        return lend?.model === fullModelId ? lend : undefined;
      }
    );
    this.adapters = new Map(providers.map(({ sourceId, provider }) => [sourceId, provider]));
  }

  /** All BYOK wrapper providers to register with the server's ProviderRegistry. */
  get providers(): ModelProvider[] {
    return [...this.adapters.values()];
  }

  /** Backwards-compatible default adapter for OpenAI callers/tests. */
  get meta() {
    return this.adapters.get('openai')!.meta;
  }

  clearCache() {
    for (const adapter of this.adapters.values()) {
      adapter.clearCache?.();
    }
  }

  /** Whether a model is one lent from a person's own provider, by the provider its reference names. */
  isDesktopModel(modelRef: string) {
    const { provider } = parseModelRef(modelRef);

    return [...this.adapters.values()].some((adapter) => adapter.meta.id === provider && adapter.meta.source === 'byok');
  }

  /**
   * A choice of a lent model is the app's to keep, and goes with each message (`RpcRequest.lend`): the cloud stores none. True when the
   * model is lent, so the stored settings are left as they are.
   */
  select(patch: SettingsPatch): boolean {
    return !!patch.activeModel && this.isDesktopModel(patch.activeModel);
  }

  /** As `select`, for a variant of a lent model. */
  setVariant(modelRef: string, _variant: string): boolean {
    return this.isDesktopModel(modelRef);
  }

  /** As `select`, for a model and its variant together. */
  selectVariant(modelRef: string, variant: string): boolean {
    return this.setVariant(modelRef, variant);
  }

  /** The settings without the lent providers: they are the person's, and their desktop shows them. */
  publicSettings(settings: PublicSettings): PublicSettings {
    return {
      ...settings,
      providers: settings.providers.filter((provider) => provider.source !== 'byok'),
      models: settings.models.filter((model) => model.source !== 'byok')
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
