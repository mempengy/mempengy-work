import { randomBytes } from 'node:crypto';
import {
  type CustomProvider,
  type ModelEntry,
  type Orchestrator,
  type ProviderAuthStatus,
  type ProviderMeta,
  type SettingsPatch,
  HELPER_ROLES,
  ORCHESTRATOR_OFF,
  ORCHESTRATOR_ROLES
} from '@mempengy/shared/ipc';
import { findModel, formatModelRef } from '@mempengy/shared/model-ref';
import { copy } from '@mempengy/themes/active';
import type { SecretStore } from './secrets';
import { DEFAULTS, type CatalogState } from './stored';

const isUrlOnly = (meta: ProviderMeta) => meta.auth.length === 1 && meta.auth[0].kind === 'url';
const hasUrlAuth = (meta: ProviderMeta) => meta.auth.some((auth) => auth.kind === 'url');

/** The chosen variants with one set, or with "" cleared. */
function withVariant(variants: Record<string, string>, model: string, variant: string): Record<string, string> {
  const next = { ...variants };
  if (variant) {
    next[model] = variant;
  } else {
    delete next[model];
  }

  return next;
}

/** The model providers and their models: which are connected, what they offer and which model is chosen. */
export class ProviderCatalog {
  constructor(
    private state: CatalogState,
    private secrets: Pick<SecretStore, 'has' | 'credential'>,
    readonly builtins: () => ProviderMeta[]
  ) {}

  /** A model is offered only while its provider is connected (has a credential; URL-based providers need none; customs must exist too). The active model must be one of them. */
  normalize() {
    const { state } = this;
    const builtins = this.builtins();
    state.models = state.models.filter((model) => {
      const builtin = builtins.find((provider) => provider.id === model.provider);
      if (builtin) {
        return isUrlOnly(builtin) || this.secrets.has(model.provider);
      }

      return !!this.customProvider(model.provider) && this.secrets.has(model.provider);
    });
    if (!findModel(state.models, state.activeModel)) {
      state.activeModel = state.models[0] ? formatModelRef(state.models[0]) : '';
    }

    // A helper model that is gone (its provider was disconnected, say) falls back to the chat's model.
    const helpers = { ...DEFAULTS.helperModels, ...state.helperModels };
    for (const role of HELPER_ROLES) {
      if (helpers[role] && !findModel(state.models, helpers[role])) {
        helpers[role] = '';
      }
    }

    state.helperModels = helpers;
    this.normalizeOrchestrator();
    // A chosen variant survives only while its model exists and the provider still offers that variant.
    const byKey = new Map(state.models.map((model) => [formatModelRef(model), model]));
    state.activeVariants = Object.fromEntries(
      Object.entries(state.activeVariants ?? {}).filter(([ref, variant]) => variant && byKey.get(ref)?.variants?.includes(variant))
    );
  }

  /** A role whose model is gone goes back: Build and Explore to the Design model, Design to the single model. */
  private normalizeOrchestrator() {
    const { state } = this;
    const orchestrator = { ...ORCHESTRATOR_OFF, ...state.orchestrator };
    for (const role of ORCHESTRATOR_ROLES) {
      if (orchestrator[role] && !findModel(state.models, orchestrator[role])) {
        orchestrator[role] = '';
      }
    }

    if (orchestrator.isOn) {
      orchestrator.design ||= state.activeModel;
      orchestrator.isOn = !!orchestrator.design;
    }

    state.orchestrator = orchestrator;
  }

  /** Takes the known models of a change. Design is never empty while Orchestrator is on: it starts as the single model. */
  private updateOrchestrator(patch: Partial<Orchestrator>) {
    const next = { ...this.state.orchestrator, isOn: patch.isOn ?? this.state.orchestrator.isOn };
    for (const role of ORCHESTRATOR_ROLES) {
      const ref = patch[role];
      const isClear = ref === '' && role !== 'design';
      if (isClear || (ref && findModel(this.state.models, ref))) {
        next[role] = ref;
      }
    }

    this.state.orchestrator = next;
  }

  /** Picking a single model is going back to one model. The role choices are kept for next time. */
  private useSingleModel(model: string) {
    this.state.activeModel = model;
    this.state.orchestrator = { ...this.state.orchestrator, isOn: false };
  }

  customProvider(id: string): CustomProvider | undefined {
    return this.state.customProviders.find((custom) => custom.id === id);
  }

  /** Providers to refresh on load: every built-in and custom provider that has a credential, plus URL-based providers when they have models. */
  connected(): string[] {
    const builtins = this.builtins();
    const ids = [
      ...builtins.filter((provider) => !isUrlOnly(provider) && this.secrets.has(provider.id)).map((provider) => provider.id),
      ...this.state.customProviders.filter((custom) => this.secrets.has(custom.id)).map((custom) => custom.id),
      ...builtins.filter((provider) => hasUrlAuth(provider) && this.hasModelsOf(provider.id)).map((provider) => provider.id)
    ];

    return [...new Set(ids)];
  }

  private hasModelsOf(provider: string): boolean {
    return this.state.models.some((model) => model.provider === provider);
  }

  /** How each provider is connected, with nothing secret in it. */
  authStatus(): Record<string, ProviderAuthStatus> {
    return Object.fromEntries([
      ...this.builtins().map((provider) => [provider.id, this.statusOf(provider)]),
      ...this.state.customProviders.map((custom) => [custom.id, this.secrets.has(custom.id) ? { connected: true, method: 'apiKey' } : { connected: false }])
    ]);
  }

  private statusOf(provider: ProviderMeta): ProviderAuthStatus {
    if (isUrlOnly(provider)) {
      return this.hasModelsOf(provider.id) ? { connected: true, method: 'url' } : { connected: false };
    }

    const credential = this.secrets.credential(provider.id);
    if (!credential) {
      return { connected: false };
    }

    if (credential.kind === 'apiKey') {
      return { connected: true, method: 'apiKey' };
    }

    return {
      connected: true,
      method: 'oauth',
      ...(credential.account ? { account: credential.account } : {}),
      ...(credential.needsReauth ? { needsReauth: true } : {})
    };
  }

  /** Replaces one provider's models (what the provider reported), keeping everyone else's. Blanks and duplicates are dropped. */
  setModels(provider: string, entries: Omit<ModelEntry, 'provider'>[]) {
    const seen = new Set<string>();
    const reported = entries.filter((entry) => {
      const id = (entry.id ?? '').trim();
      if (!id || seen.has(id)) {
        return false;
      }

      seen.add(id);

      return true;
    });
    this.state.models = [
      ...this.state.models.filter((model) => model.provider !== provider),
      ...reported.map((entry) => ({
        provider,
        id: entry.id.trim(),
        ...(entry.name ? { name: entry.name } : {}),
        ...(entry.variants?.length ? { variants: entry.variants } : {}),
        ...(entry.modalities ? { modalities: entry.modalities } : {}),
        ...(entry.vision !== undefined ? { vision: entry.vision } : {}),
        ...(entry.contextWindow !== undefined ? { contextWindow: entry.contextWindow } : {})
      }))
    ];
    this.normalize();
  }

  setOllamaUrl(url: string) {
    this.state.ollamaUrl = url.trim() || DEFAULTS.ollamaUrl;
  }

  /** A user provider (an OpenAI-compatible endpoint) that may be added. Throws with a plain message when invalid. */
  newCustomProvider(name: string, baseUrl: string): CustomProvider {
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

    const isSame = (custom: CustomProvider) => custom.baseUrl.toLowerCase() === url.toLowerCase() && custom.name.toLowerCase() === trimmedName.toLowerCase();
    if (this.state.customProviders.some(isSame)) {
      throw new Error(copy.system.settings.providerExists);
    }

    return { id: `custom-${randomBytes(6).toString('hex')}`, name: trimmedName, baseUrl: url };
  }

  addCustomProvider(provider: CustomProvider) {
    this.state.customProviders = [...this.state.customProviders, provider];
    this.normalize();
  }

  removeCustomProvider(id: string) {
    this.state.customProviders = this.state.customProviders.filter((custom) => custom.id !== id);
    this.normalize(); // its models go with it
  }

  /** Sets (or with 0, clears) the context window for one model. */
  setContextLimit(model: string, tokens: number) {
    const next = { ...this.state.contextLimits };
    if (tokens > 0) {
      next[model] = Math.round(tokens);
    } else {
      delete next[model];
    }

    this.state.contextLimits = next;
  }

  /** Sets (or with "", clears) the variant of one model. Refuses a variant the model does not offer. */
  setVariant(model: string, variant: string) {
    if (variant && !findModel(this.state.models, model)?.variants?.includes(variant)) {
      throw new Error(copy.system.settings.noVariant(model, variant));
    }

    this.state.activeVariants = withVariant(this.state.activeVariants, model, variant);
  }

  /** Selects a model and its variant together, so the active model cannot be left behind on a variant choice. */
  selectModelVariant(model: string, variant: string) {
    if (!findModel(this.state.models, model)) {
      throw new Error(copy.system.settings.unknownModel(model));
    }

    this.setVariant(model, variant);
    this.useSingleModel(model);
  }

  update({ activeModel, helperModels, orchestrator }: SettingsPatch) {
    if (activeModel) {
      this.useSingleModel(activeModel);
    }

    if (orchestrator) {
      this.updateOrchestrator(orchestrator);
    }

    const next = { ...this.state.helperModels };
    for (const role of HELPER_ROLES) {
      const ref = helperModels?.[role];
      if (typeof ref === 'string' && (ref === '' || findModel(this.state.models, ref))) {
        next[role] = ref;
      }
    }

    this.state.helperModels = next;
    this.normalize();
  }
}
