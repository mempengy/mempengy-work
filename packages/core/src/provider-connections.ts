import type { Connected, ModelEntry, ProviderId, PublicSettings } from '@mempengy/shared/ipc';
import { errorMessage } from '@mempengy/shared/errors';
import { copy } from '@mempengy/themes/active';
import { ProviderError, type ProviderAuthManager, type ProviderRegistry } from './agent/providers';
import type { Settings } from './settings';

export type SettingsMutator = <Result>(work: (settings: Settings) => Result) => Promise<Result> | Result;

/**
 * Connecting to and disconnecting from model providers. A method throws only when nothing was saved. When the connection was saved
 * but its model list could not be loaded, the result says so in `warning`.
 */
export class ProviderConnections {
  constructor(
    private settings: Settings,
    private providers: Pick<ProviderRegistry, 'listModels' | 'clearUsageCache' | 'getUsageLimits' | 'signOut'>,
    private auth: Pick<ProviderAuthManager, 'cancel'>,
    private mutateSettings: SettingsMutator = (work) => work(this.settings)
  ) {}

  /** Connecting = the provider accepts the key. Its model list then becomes the picker's entries for that provider. */
  async connect(provider: ProviderId, key: string): Promise<Connected> {
    const apiKey = key.trim();
    let entries: Omit<ModelEntry, 'provider'>[] = [];
    let failed: string | undefined;
    try {
      entries = await this.providers.listModels(provider, { apiKey });
    } catch (e) {
      if (e instanceof ProviderError && e.rejected) {
        throw new Error(copy.system.providers.rejected);
      }

      failed = errorMessage(e);
    }

    this.providers.clearUsageCache(provider);
    const settings = await this.mutateSettings((current) => {
      current.setKey(provider, apiKey);

      return current.setProviderModels(provider, entries);
    });
    if (failed === undefined) {
      void this.providers.getUsageLimits(provider, { force: true });
    }

    return failed === undefined ? { settings } : { settings, warning: copy.system.providers.keySaved(failed) };
  }

  async connectOllama(url: string): Promise<PublicSettings> {
    const entries = await this.providers.listModels('ollama', { baseUrl: url }).catch(() => {
      throw new Error(copy.system.providers.noOllama(url));
    });

    return this.mutateSettings((current) => {
      current.setOllamaUrl(url);

      return current.setProviderModels('ollama', entries);
    });
  }

  /** The sign-out is tried before the tokens go. If the provider could not confirm it, the tokens go anyway and the result says so. */
  async disconnect(provider: ProviderId): Promise<Connected> {
    this.auth.cancel(provider);
    const isConfirmed = await this.providers.signOut(provider);
    this.providers.clearUsageCache(provider);
    const settings = await this.mutateSettings((current) => current.clearKey(provider));

    return isConfirmed ? { settings } : { settings, warning: copy.system.auth.chatgpt.revokeUnconfirmed };
  }

  /** The provider is saved first, because the registry can only ask one it knows. */
  async addCustom(name: string, baseUrl: string, key: string): Promise<Connected> {
    const apiKey = key.trim();
    const provider = await this.mutateSettings((current) => current.addCustomProvider(name, baseUrl, apiKey));
    let failed: string | undefined;
    let settings: PublicSettings;
    try {
      const entries = await this.providers.listModels(provider.id, { apiKey, baseUrl: provider.baseUrl });
      settings = await this.mutateSettings((current) => current.setProviderModels(provider.id, entries));
    } catch (e) {
      failed = errorMessage(e);
      settings = await this.mutateSettings((current) => current.public());
    }

    return failed === undefined ? { settings } : { settings, warning: copy.system.providers.providerSaved(failed) };
  }

  removeCustom(id: string): Promise<PublicSettings> | PublicSettings {
    this.providers.clearUsageCache(id);

    return this.mutateSettings((current) => current.removeCustomProvider(id));
  }
}
