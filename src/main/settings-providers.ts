import { randomBytes } from 'node:crypto';
import { type CustomProvider, type ModelEntry, type ProviderId, type SearchProviderId, SEARCH_PROVIDERS } from '../shared/ipc';
import { writeAtomic } from './json-file';
import { copy } from '../themes/active';
import { findModel } from '../shared/model-ref';
import { SettingsFile } from './settings-base';
import { DEFAULTS } from './settings-stored';

/** Model and search providers: their keys, their models and the custom ones. */
export class ProviderSettings extends SettingsFile {
  /** Replaces one provider's models (what the provider reported), keeping everyone else's. Blanks and duplicates are dropped. */
  setProviderModels(provider: string, entries: Omit<ModelEntry, 'provider'>[]) {
    const seen = new Set<string>();
    const clean = entries.filter((e) => {
      const id = (e.id ?? '').trim();
      if (!id || seen.has(id)) {
        return false;
      }

      seen.add(id);

      return true;
    });
    this.stored.models = [
      ...this.stored.models.filter((model) => model.provider !== provider),
      ...clean.map((e) => ({
        provider,
        id: (e.id ?? '').trim(),
        ...(e.variants?.length ? { variants: e.variants } : {}),
        ...(e.modalities ? { modalities: e.modalities } : {}),
        ...(e.vision !== undefined ? { vision: e.vision } : {}),
        ...(e.contextWindow !== undefined ? { contextWindow: e.contextWindow } : {})
      }))
    ];
    this.normalize();
    this.save();
    this.changed.emit();

    return this.public();
  }

  setOllamaUrl(url: string) {
    this.stored.ollamaUrl = url.trim() || DEFAULTS.ollamaUrl;
    this.save();
    this.changed.emit();
  }

  /** Main-process only. Returns the bearer/API token for a provider regardless of whether it came from an API key or OAuth. */
  getKey(provider: string): string | undefined {
    const cred = this.getCredential(provider);
    if (!cred) {
      return undefined;
    }

    return cred.kind === 'oauth' ? cred.accessToken : cred.apiKey;
  }

  /** Flags (or clears) `needsReauth` on an existing OAuth credential without dropping metadata. */
  setNeedsReauth(provider: ProviderId, needsReauth: boolean) {
    const cred = this.getCredential(provider);
    if (!cred || cred.kind !== 'oauth' || !!cred.needsReauth === needsReauth) {
      return this.public();
    }

    return this.setCredential(provider, { ...cred, needsReauth });
  }

  /** Main-process only. Never forwarded to the renderer. */
  getSearchKey(provider: SearchProviderId): string | undefined {
    const enc = this.secrets[`search:${provider}`];
    if (!enc) {
      return undefined;
    }

    try {
      return this.cipher.decrypt(enc);
    } catch {
      return undefined;
    }
  }

  setSearchKey(provider: SearchProviderId, key: string) {
    if (!this.cipher.available()) {
      throw new Error(copy.system.settings.noSecureKey);
    }

    const trimmedKey = key.trim();
    if (!trimmedKey) {
      throw new Error(copy.system.settings.emptyKey);
    }

    this.secrets[`search:${provider}`] = this.cipher.encrypt(trimmedKey);
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);

    return this.public();
  }

  clearSearchKey(provider: SearchProviderId) {
    delete this.secrets[`search:${provider}`];
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);

    return this.public();
  }

  setSearch(patch: { provider?: SearchProviderId; searxngUrl?: string }) {
    if (patch.provider && SEARCH_PROVIDERS.some((provider) => provider.id === patch.provider)) {
      this.stored.searchProvider = patch.provider;
    }

    if (typeof patch.searxngUrl === 'string') {
      this.stored.searxngUrl = patch.searxngUrl.trim().replace(/\/+$/, '');
    }

    this.save();

    return this.public();
  }

  /** Set (or with 0, clear) the context window for one model. */
  setContextLimit(model: string, tokens: number) {
    const next = { ...this.stored.contextLimits };
    if (tokens > 0) {
      next[model] = Math.round(tokens);
    } else {
      delete next[model];
    }

    this.stored.contextLimits = next;
    this.save();

    return this.public();
  }

  /** Set (or with "", clear) the variant of one model. Refuses a variant the model does not offer. */
  setVariant(model: string, variant: string) {
    const next = { ...this.stored.activeVariants };
    if (variant && !findModel(this.stored.models, model)?.variants?.includes(variant)) {
      throw new Error(copy.system.settings.noVariant(model, variant));
    }

    if (variant) {
      next[model] = variant;
    } else {
      delete next[model];
    }

    this.stored.activeVariants = next;
    this.save();

    return this.public();
  }

  /** Select a model and its variant together, so the active model cannot be left behind on a variant choice. */
  selectModelVariant(model: string, variant: string) {
    const entry = findModel(this.stored.models, model);
    if (!entry) {
      throw new Error(copy.system.settings.unknownModel(model));
    }

    if (variant && !entry.variants?.includes(variant)) {
      throw new Error(copy.system.settings.noVariant(model, variant));
    }

    const next = { ...this.stored.activeVariants };
    if (variant) {
      next[model] = variant;
    } else {
      delete next[model];
    }

    this.stored.activeModel = model;
    this.stored.activeVariants = next;
    this.save();

    return this.public();
  }

  setKey(provider: ProviderId, key: string) {
    return this.setCredential(provider, { kind: 'apiKey', apiKey: key });
  }

  clearKey(provider: ProviderId) {
    delete this.secrets[provider];
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);
    this.normalize(); // its models go with it
    this.save();
    this.changed.emit();

    return this.public();
  }

  /** Adds a user provider (an OpenAI-compatible endpoint) and stores its key. Throws with a plain message when invalid. */
  addCustomProvider(name: string, baseUrl: string, key: string): CustomProvider {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new Error(copy.system.settings.providerName);
    }

    if (trimmedName.length > 40) {
      throw new Error(copy.system.settings.providerNameLimit);
    }

    const url = baseUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/.+/i.test(url)) {
      throw new Error(copy.system.settings.baseUrl);
    }

    if (
      this.stored.customProviders.some(
        (custom) => custom.baseUrl.toLowerCase() === url.toLowerCase() && custom.name.toLowerCase() === trimmedName.toLowerCase()
      )
    ) {
      throw new Error(copy.system.settings.providerExists);
    }

    if (!this.cipher.available()) {
      throw new Error(copy.system.settings.noSecureKey);
    }

    const trimmedKey = key.trim();
    if (!trimmedKey) {
      throw new Error(copy.system.settings.emptyKey);
    }

    const id = `custom-${randomBytes(6).toString('hex')}`;
    this.secrets[id] = this.cipher.encrypt(trimmedKey);
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);
    this.stored.customProviders = [...this.stored.customProviders, { id, name: trimmedName, baseUrl: url }];
    this.normalize();
    this.save();
    this.changed.emit();

    return { id, name: trimmedName, baseUrl: url };
  }

  /** Removes a user provider: the entry, its key, and its models (normalize drops the rest). */
  removeCustomProvider(id: string) {
    this.stored.customProviders = this.stored.customProviders.filter((custom) => custom.id !== id);
    delete this.secrets[id];
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);
    this.normalize();
    this.save();
    this.changed.emit();

    return this.public();
  }
}
