import type { ComputerMode } from '../shared/computer';
import { mkdirSync } from 'node:fs';
import { seesImages } from '../shared/vision';
import { Changed } from './changes';
import { join } from 'node:path';
import {
  type CustomProvider,
  type HelperRole,
  type Profile,
  type ProviderAuthStatus,
  type ProviderId,
  type ProviderMeta,
  type PublicSettings,
  type SearchProviderId,
  DEFAULT_PERSONA,
  HELPER_ROLES,
  SEARCH_PROVIDERS
} from '../shared/ipc';
import type { SandboxConfig } from '../shared/events';
import { readJson, writeAtomic } from './json-file';
import { DEFAULT_BUDGET_TOKENS, DEFAULT_HATCH_LIMIT, DEFAULT_PARALLEL_AGENTS, PARALLEL_AGENTS_RANGE, UNLIMITED_BUDGET } from '../shared/huddle/hats';
import { copy } from '../themes/active';
import { findModel, formatModelRef } from '../shared/model-ref';
import { type Cipher, type ProviderCredential, serializeCredential, parseCredential, isUrlOnly, hasUrlAuth, type Stored, DEFAULTS } from './settings-stored';

/** The two files settings live in, and what the window is shown of them. */
export class SettingsFile {
  /** Credentials, providers and model lists: what the agent's models are made from. */
  readonly changed = new Changed();

  protected stored: Stored;

  protected secrets: Partial<Record<string, string>> = {}; // provider (or "search:<id>") -> encrypted base64

  private sFile: string;

  protected kFile: string;

  constructor(
    dir: string,
    protected cipher: Cipher,
    private sandboxInfo: () => { available: boolean; label: string | null } = () => ({ available: false, label: null }),
    private providersMeta: () => ProviderMeta[] = () => []
  ) {
    mkdirSync(dir, { recursive: true });
    this.sFile = join(dir, 'settings.json');
    this.kFile = join(dir, 'secrets.json');
    const raw = readJson<Partial<Stored>>(this.sFile, {});
    this.stored = { ...DEFAULTS, ...raw, sandbox: { ...DEFAULTS.sandbox, ...(raw.sandbox ?? {}) }, profile: { ...DEFAULTS.profile, ...(raw.profile ?? {}) } };
    // Settings saved before onboarding existed belong to someone already using the app.
    if (raw.onboarded === undefined && Object.keys(raw).length > 0) {
      this.stored.onboarded = true;
      // 'Mempengy' was the default persona name back then.
      if (this.stored.profile.personaName === 'Mempengy') {
        this.stored.profile.personaName = DEFAULT_PERSONA;
      }
    }

    this.secrets = readJson(this.kFile, {});
    this.normalize();
  }

  /** A model is offered only while its provider is connected (has a credential; URL-based providers need none; customs must exist too). The active model must be one of them. */
  protected normalize() {
    const builtins = this.providersMeta();
    this.stored.models = this.stored.models.filter((model) => {
      const builtin = builtins.find((provider) => provider.id === model.provider);
      if (builtin) {
        return isUrlOnly(builtin) || !!this.secrets[model.provider];
      }

      return this.stored.customProviders.some((custom) => custom.id === model.provider && !!this.secrets[custom.id]);
    });
    if (!findModel(this.stored.models, this.stored.activeModel)) {
      this.stored.activeModel = this.stored.models[0] ? formatModelRef(this.stored.models[0]) : '';
    }

    // A helper model that is gone (its provider was disconnected, say) falls back to the chat's model.
    const helpers = { ...DEFAULTS.helperModels, ...(this.stored.helperModels ?? {}) };
    for (const role of HELPER_ROLES) {
      if (helpers[role] && !findModel(this.stored.models, helpers[role])) {
        helpers[role] = '';
      }
    }

    this.stored.helperModels = helpers;
    // There used to be a separate model for Code chats; it is gone, so a saved one is dropped.
    delete (this.stored as { codeModel?: string }).codeModel;
    // A chosen variant survives only while its model exists and the provider still offers that variant.
    const byKey = new Map(this.stored.models.map((model) => [formatModelRef(model), model]));
    this.stored.activeVariants = Object.fromEntries(
      Object.entries(this.stored.activeVariants ?? {}).filter(([ref, variant]) => variant && byKey.get(ref)?.variants?.includes(variant))
    );
  }

  /** Providers Mempengy would refresh on load: every built-in and custom provider that has a credential, plus URL-based providers when they have models. */
  connectedProviders(): string[] {
    const builtins = this.providersMeta();
    const ids = [
      ...builtins.filter((provider) => !isUrlOnly(provider) && !!this.secrets[provider.id]).map((provider) => provider.id),
      ...this.stored.customProviders.filter((custom) => !!this.secrets[custom.id]).map((custom) => custom.id),
      ...builtins
        .filter((provider) => hasUrlAuth(provider) && this.stored.models.some((model) => model.provider === provider.id))
        .map((provider) => provider.id)
    ];

    return [...new Set(ids)];
  }

  protected save() {
    writeAtomic(this.sFile, JSON.stringify(this.stored, null, 2));
  }

  /** Main-process only. Returns the decoded credential (API key or OAuth token bundle). Never forwarded to the renderer. */
  getCredential(provider: string): ProviderCredential | undefined {
    const enc = this.secrets[provider];
    if (!enc) {
      return undefined;
    }

    try {
      return parseCredential(this.cipher.decrypt(enc));
    } catch {
      return undefined;
    }
  }

  /** Stores an encrypted credential (API key or OAuth token bundle) for a provider. */
  setCredential(provider: ProviderId, cred: ProviderCredential) {
    if (!this.cipher.available()) {
      throw new Error(copy.system.settings.noSecureCredentials);
    }

    if (cred.kind === 'apiKey' && !cred.apiKey.trim()) {
      throw new Error(copy.system.settings.emptyKey);
    }

    if (cred.kind === 'oauth' && !cred.accessToken) {
      throw new Error(copy.system.settings.emptyToken);
    }

    const normalized: ProviderCredential = cred.kind === 'apiKey' ? { kind: 'apiKey', apiKey: cred.apiKey.trim() } : cred;
    this.secrets[provider] = this.cipher.encrypt(serializeCredential(normalized));
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);
    this.changed.emit();

    return this.public();
  }

  get permissionMode() {
    return this.stored.permissionMode;
  }

  get huddleBudget(): number {
    const budget = this.stored.huddleBudget;

    if (budget === UNLIMITED_BUDGET) {
      return UNLIMITED_BUDGET;
    }

    return Number.isFinite(budget) && budget >= 100_000 ? Math.round(budget) : DEFAULT_BUDGET_TOKENS;
  }

  get maxParallelAgents(): number {
    const limit = this.stored.maxParallelAgents;

    return Number.isInteger(limit) && limit >= PARALLEL_AGENTS_RANGE.min && limit <= PARALLEL_AGENTS_RANGE.max ? limit : DEFAULT_PARALLEL_AGENTS;
  }

  get huddleEnabled(): boolean {
    return this.stored.huddleEnabled === true;
  }

  get huddleHatch(): boolean {
    return this.stored.huddleHatch !== false;
  }

  get huddleHatchLimit(): number {
    const limit = this.stored.huddleHatchLimit;

    return Number.isInteger(limit) && limit >= 1 && limit <= 100 ? limit : DEFAULT_HATCH_LIMIT;
  }

  /** Asks unless the user chose otherwise. Whoever had switched computer use on keeps not being asked. */
  get computerAccess(): ComputerMode {
    return this.stored.computerAccess ?? (this.stored.computerUse === true ? 'always' : 'ask');
  }

  get sandbox(): SandboxConfig {
    return this.stored.sandbox;
  }

  get searchProvider(): SearchProviderId {
    return this.stored.searchProvider;
  }

  get searxngUrl(): string {
    return this.stored.searxngUrl;
  }

  get contextLimits() {
    return this.stored.contextLimits;
  }

  /** The model's chosen variant (reasoning effort etc.); "" when the provider default applies. */
  /** Whether "provider:model" can be shown pictures. */
  seesImages(model: string): boolean {
    return seesImages(model, findModel(this.stored.models, model)?.vision);
  }

  variantOf(model: string): string {
    return this.stored.activeVariants[model] ?? '';
  }

  get instructions() {
    return this.stored.instructions;
  }

  get profile(): Profile {
    return this.stored.profile;
  }

  get disabledSkills() {
    return this.stored.disabledSkills;
  }

  get ollamaUrl() {
    return this.stored.ollamaUrl;
  }

  get workspace() {
    return this.stored.workspace;
  }

  get activeModel() {
    return this.stored.activeModel;
  }

  /** The model for one kind of helper work, or "" when the chat's own model should do it. */
  helperFor(role: HelperRole): string {
    return this.stored.helperModels[role];
  }

  get customProviders(): CustomProvider[] {
    return this.stored.customProviders;
  }

  customProvider(id: string): CustomProvider | undefined {
    return this.stored.customProviders.find((custom) => custom.id === id);
  }

  public(): PublicSettings {
    const providers = this.providersMeta();
    const keys = Object.fromEntries([
      ...providers.map((provider) => [provider.id, !!this.secrets[provider.id]]),
      ...this.stored.customProviders.map((custom) => [custom.id, !!this.secrets[custom.id]])
    ]) as Record<string, boolean>;
    const authStatus: Record<string, ProviderAuthStatus> = {};
    for (const provider of providers) {
      if (isUrlOnly(provider)) {
        const connected = this.stored.models.some((model) => model.provider === provider.id);
        authStatus[provider.id] = { connected, ...(connected ? { method: 'url' as const } : {}) };
        continue;
      }

      const cred = this.getCredential(provider.id);
      if (!cred) {
        authStatus[provider.id] = { connected: false };
      } else if (cred.kind === 'oauth') {
        authStatus[provider.id] = {
          connected: true,
          method: 'oauth',
          ...(cred.account ? { account: cred.account } : {}),
          ...(cred.needsReauth ? { needsReauth: true } : {})
        };
      } else {
        authStatus[provider.id] = { connected: true, method: 'apiKey' };
      }
    }

    for (const custom of this.stored.customProviders) {
      authStatus[custom.id] = { connected: !!this.secrets[custom.id], ...(this.secrets[custom.id] ? { method: 'apiKey' as const } : {}) };
    }

    const searchKeys = Object.fromEntries(SEARCH_PROVIDERS.map((provider) => [provider.id, !!this.secrets[`search:${provider.id}`]])) as Record<
      SearchProviderId,
      boolean
    >;
    const { disabledSkills: _d, computerUse: _c, searchProvider, searxngUrl, ...visible } = this.stored;
    const sb = this.sandboxInfo();

    return {
      providers,
      keys,
      authStatus,
      ...visible,
      computerAccess: this.computerAccess,
      search: { provider: searchProvider, searxngUrl, keys: searchKeys },
      sandboxAvailable: sb.available,
      sandboxLabel: sb.label,
      encryptionAvailable: this.cipher.available()
    };
  }
}
