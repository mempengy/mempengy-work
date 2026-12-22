import type { Connected, ModelEntry, ProviderId, PublicSettings } from '../shared/ipc';
import { errorMessage } from '../shared/errors';
import { copy } from '../themes/active';
import { ProviderError, type ProviderAuthManager, type ProviderRegistry } from './agent/providers';
import type { Settings } from './settings';

/**
 * Connecting to and disconnecting from model providers. A method throws only when nothing was saved. When the connection was saved
 * but its model list could not be loaded, the result says so in `warning`.
 */
export class ProviderConnections {
  constructor(
    private settings: Settings,
    private providers: Pick<ProviderRegistry, 'listModels' | 'clearUsageCache' | 'getUsageLimits'>,
    private auth: Pick<ProviderAuthManager, 'cancel'>
  ) {}

  /** Connecting = the provider accepts the key. Its model list then becomes the picker's entries for that provider. */
  async connect(p: ProviderId, key: string): Promise<Connected> {
    const apiKey = key.trim();
    let entries: Omit<ModelEntry, 'provider'>[] = [];
    let failed: string | undefined;
    try {
      entries = await this.providers.listModels(p, { apiKey });
    } catch (e) {
      if (e instanceof ProviderError && e.rejected) {
        throw new Error(copy.system.providers.rejected);
      }

      failed = errorMessage(e);
    }

    this.settings.setKey(p, apiKey);
    this.providers.clearUsageCache(p);
    this.settings.setProviderModels(p, entries);
    if (failed === undefined) {
      void this.providers.getUsageLimits(p, { force: true });
    }

    return this.result(failed, copy.system.providers.keySaved);
  }

  async connectOllama(url: string): Promise<PublicSettings> {
    const entries = await this.providers.listModels('ollama', { baseUrl: url }).catch(() => {
      throw new Error(copy.system.providers.noOllama(url));
    });
    this.settings.setOllamaUrl(url);

    return this.settings.setProviderModels('ollama', entries);
  }

  disconnect(p: ProviderId): PublicSettings {
    this.auth.cancel(p);
    this.providers.clearUsageCache(p);

    return this.settings.clearKey(p);
  }

  /** The provider is saved first, because the registry can only ask one it knows. */
  async addCustom(name: string, baseUrl: string, key: string): Promise<Connected> {
    const apiKey = key.trim();
    const p = this.settings.addCustomProvider(name, baseUrl, apiKey);
    let failed: string | undefined;
    try {
      this.settings.setProviderModels(p.id, await this.providers.listModels(p.id, { apiKey, baseUrl: p.baseUrl }));
    } catch (e) {
      failed = errorMessage(e);
    }

    return this.result(failed, copy.system.providers.providerSaved);
  }

  removeCustom(id: string): PublicSettings {
    this.providers.clearUsageCache(id);

    return this.settings.removeCustomProvider(id);
  }

  private result(failed: string | undefined, words: (why: string) => string): Connected {
    const settings = this.settings.public();

    return failed === undefined ? { settings } : { settings, warning: words(failed) };
  }
}
