import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { seesImages } from '../shared/vision';
import { randomBytes } from 'node:crypto';
import { Changed } from './changes';
import { join } from 'node:path';
import type {
  CustomProvider,
  HelperModels,
  HelperRole,
  ModelEntry,
  Profile,
  ProviderAuthStatus,
  ProviderId,
  ProviderMeta,
  PublicSettings,
  SearchProviderId,
  SettingsPatch
} from '../shared/ipc';
import { DEFAULT_PERSONA, HELPER_ROLES, PROFILE_LIMITS, SEARCH_PROVIDERS } from '../shared/ipc';
import type { PermissionMode, SandboxConfig } from '../shared/events';
import { readJson, writeAtomic } from './json-file';
import { DEFAULT_BUDGET_TOKENS, DEFAULT_HATCH_LIMIT, DEFAULT_PARALLEL_AGENTS, PARALLEL_AGENTS_RANGE, UNLIMITED_BUDGET } from '../shared/huddle/hats';
import { copy } from '../themes/active';
import { findModel, formatModelRef } from '../shared/model-ref';

/** Encrypts secrets at rest. Electron's safeStorage (macOS Keychain) in the app; swappable in tests. */
export interface Cipher {
  available(): boolean;
  encrypt(plain: string): string; // base64
  decrypt(b64: string): string;
}

/** Stored credential for a model provider. Legacy plain-string entries in secrets.json deserialize as `apiKey`. */
export type ProviderCredential =
  | { kind: 'apiKey'; apiKey: string }
  | {
      kind: 'oauth';
      accessToken: string;
      refreshToken?: string;
      expiresAt?: number;
      scope?: string;
      account?: string;
      needsReauth?: boolean;
    };

const CREDENTIAL_PREFIX = '__cred__:';

function serializeCredential(cred: ProviderCredential): string {
  if (cred.kind === 'apiKey') {
    return cred.apiKey;
  }

  return `${CREDENTIAL_PREFIX}${JSON.stringify(cred)}`;
}

function parseCredential(raw: string): ProviderCredential | undefined {
  if (!raw) {
    return undefined;
  }

  if (raw.startsWith(CREDENTIAL_PREFIX)) {
    try {
      const parsed = JSON.parse(raw.slice(CREDENTIAL_PREFIX.length)) as Partial<ProviderCredential>;
      if (parsed.kind === 'oauth' && typeof parsed.accessToken === 'string' && parsed.accessToken) {
        return parsed as ProviderCredential;
      }

      if (parsed.kind === 'apiKey' && typeof parsed.apiKey === 'string' && parsed.apiKey) {
        return parsed as ProviderCredential;
      }
    } catch {
      return undefined;
    }

    return undefined;
  }

  return { kind: 'apiKey', apiKey: raw };
}

const isUrlOnly = (meta: ProviderMeta) => meta.auth.length === 1 && meta.auth[0].kind === 'url';
const hasUrlAuth = (meta: ProviderMeta) => meta.auth.some((a) => a.kind === 'url');

interface Stored {
  ollamaUrl: string;
  /** User-added OpenAI-compatible providers. */
  customProviders: CustomProvider[];
  models: ModelEntry[];
  activeModel: string;
  /** "provider:model" for each kind of helper work; empty means the chat's own model. */
  helperModels: HelperModels;
  workspace: string | null;
  recents: string[];
  /** Context window overrides by "provider:model", in tokens. */
  contextLimits: Record<string, number>;
  /** The chosen variant (reasoning effort etc.) per "provider:model". */
  activeVariants: Record<string, string>;
  permissionMode: PermissionMode;
  sandbox: SandboxConfig;
  computerUse: boolean;
  searchProvider: SearchProviderId;
  searxngUrl: string;
  instructions: string;
  profile: Profile;
  onboarded: boolean;
  /** Skill ids ("user:name" / "project:name") the user switched off. */
  disabledSkills: string[];
  /** Tokens a new huddle may spend before it pauses and asks. */
  huddleBudget: number;
  maxParallelAgents: number;
  /** Experimental: whether huddles are available at all. */
  huddleEnabled: boolean;
  /** Experimental: whether agents get the CodeGraph code-graph tool (and the project is indexed into .codegraph/). */
  codegraphEnabled: boolean;
  /** Whether the facilitator may hatch experts of its own, kept in the chat. */
  huddleHatch: boolean;
  huddleHatchLimit: number;
}

const DEFAULTS: Stored = {
  ollamaUrl: 'http://127.0.0.1:11434',
  customProviders: [],
  models: [], // nothing is available until a provider is connected
  activeModel: '',
  helperModels: { explore: '', research: '', quick: '' },
  workspace: null,
  recents: [],
  contextLimits: {},
  activeVariants: {},
  permissionMode: 'ask',
  sandbox: { enabled: true, network: false, registries: true },
  computerUse: false,
  searchProvider: 'duckduckgo',
  searxngUrl: '',
  instructions: '',
  profile: { personaName: DEFAULT_PERSONA, tone: '', userName: '' },
  disabledSkills: [],
  huddleBudget: DEFAULT_BUDGET_TOKENS,
  maxParallelAgents: DEFAULT_PARALLEL_AGENTS,
  huddleEnabled: false,
  codegraphEnabled: false,
  huddleHatch: true,
  huddleHatchLimit: DEFAULT_HATCH_LIMIT,
  onboarded: false
};

export class Settings {
  /** Credentials, providers and model lists: what the agent's models are made from. */
  readonly changed = new Changed();
  private data: Stored;
  private secrets: Partial<Record<string, string>> = {}; // provider (or "search:<id>") -> encrypted base64
  private sFile: string;
  private kFile: string;

  constructor(
    dir: string,
    private cipher: Cipher,
    private sandboxInfo: () => { available: boolean; label: string | null } = () => ({ available: false, label: null }),
    private providersMeta: () => ProviderMeta[] = () => []
  ) {
    mkdirSync(dir, { recursive: true });
    this.sFile = join(dir, 'settings.json');
    this.kFile = join(dir, 'secrets.json');
    const raw = readJson<Partial<Stored>>(this.sFile, {});
    this.data = { ...DEFAULTS, ...raw, sandbox: { ...DEFAULTS.sandbox, ...(raw.sandbox ?? {}) }, profile: { ...DEFAULTS.profile, ...(raw.profile ?? {}) } };
    // Settings saved before onboarding existed belong to someone already using the app.
    if (raw.onboarded === undefined && Object.keys(raw).length > 0) {
      this.data.onboarded = true;
      // 'Mempengy' was the default persona name back then.
      if (this.data.profile.personaName === 'Mempengy') {
        this.data.profile.personaName = DEFAULT_PERSONA;
      }
    }

    this.secrets = readJson(this.kFile, {});
    this.normalize();
  }

  /** A model is offered only while its provider is connected (has a credential; URL-based providers need none; customs must exist too). The active model must be one of them. */
  private normalize() {
    const builtins = this.providersMeta();
    this.data.models = this.data.models.filter((m) => {
      const builtin = builtins.find((p) => p.id === m.provider);
      if (builtin) {
        return isUrlOnly(builtin) || !!this.secrets[m.provider];
      }

      return this.data.customProviders.some((c) => c.id === m.provider && !!this.secrets[c.id]);
    });
    if (!findModel(this.data.models, this.data.activeModel)) {
      this.data.activeModel = this.data.models[0] ? formatModelRef(this.data.models[0]) : '';
    }

    // A helper model that is gone (its provider was disconnected, say) falls back to the chat's model.
    const helpers = { ...DEFAULTS.helperModels, ...(this.data.helperModels ?? {}) };
    for (const role of HELPER_ROLES) {
      if (helpers[role] && !findModel(this.data.models, helpers[role])) {
        helpers[role] = '';
      }
    }

    this.data.helperModels = helpers;
    // There used to be a separate model for Code chats; it is gone, so a saved one is dropped.
    delete (this.data as { codeModel?: string }).codeModel;
    // A chosen variant survives only while its model exists and the provider still offers that variant.
    const byKey = new Map(this.data.models.map((m) => [formatModelRef(m), m]));
    this.data.activeVariants = Object.fromEntries(Object.entries(this.data.activeVariants ?? {}).filter(([k, v]) => v && byKey.get(k)?.variants?.includes(v)));
  }

  /** Providers Mempengy would refresh on load: every built-in and custom provider that has a credential, plus URL-based providers when they have models. */
  connectedProviders(): string[] {
    const builtins = this.providersMeta();
    const ids = [
      ...builtins.filter((p) => !isUrlOnly(p) && !!this.secrets[p.id]).map((p) => p.id),
      ...this.data.customProviders.filter((c) => !!this.secrets[c.id]).map((c) => c.id),
      ...builtins.filter((p) => hasUrlAuth(p) && this.data.models.some((m) => m.provider === p.id)).map((p) => p.id)
    ];

    return [...new Set(ids)];
  }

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
    this.data.models = [
      ...this.data.models.filter((m) => m.provider !== provider),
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
    this.data.ollamaUrl = url.trim() || DEFAULTS.ollamaUrl;
    this.save();
    this.changed.emit();
  }

  private save() {
    writeAtomic(this.sFile, JSON.stringify(this.data, null, 2));
  }

  /** Main-process only. Returns the decoded credential (API key or OAuth token bundle). Never forwarded to the renderer. */
  getCredential(p: string): ProviderCredential | undefined {
    const enc = this.secrets[p];
    if (!enc) {
      return undefined;
    }

    try {
      return parseCredential(this.cipher.decrypt(enc));
    } catch {
      return undefined;
    }
  }

  /** Main-process only. Returns the bearer/API token for a provider regardless of whether it came from an API key or OAuth. */
  getKey(p: string): string | undefined {
    const cred = this.getCredential(p);
    if (!cred) {
      return undefined;
    }

    return cred.kind === 'oauth' ? cred.accessToken : cred.apiKey;
  }

  /** Stores an encrypted credential (API key or OAuth token bundle) for a provider. */
  setCredential(p: ProviderId, cred: ProviderCredential) {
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
    this.secrets[p] = this.cipher.encrypt(serializeCredential(normalized));
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);
    this.changed.emit();

    return this.public();
  }

  /** Flags (or clears) `needsReauth` on an existing OAuth credential without dropping metadata. */
  setNeedsReauth(p: ProviderId, needsReauth: boolean) {
    const cred = this.getCredential(p);
    if (!cred || cred.kind !== 'oauth' || !!cred.needsReauth === needsReauth) {
      return this.public();
    }

    return this.setCredential(p, { ...cred, needsReauth });
  }

  get permissionMode() {
    return this.data.permissionMode;
  }

  get huddleBudget(): number {
    const n = this.data.huddleBudget;

    return n === UNLIMITED_BUDGET ? UNLIMITED_BUDGET : Number.isFinite(n) && n >= 100_000 ? Math.round(n) : DEFAULT_BUDGET_TOKENS;
  }

  get maxParallelAgents(): number {
    const n = this.data.maxParallelAgents;

    return Number.isInteger(n) && n >= PARALLEL_AGENTS_RANGE.min && n <= PARALLEL_AGENTS_RANGE.max ? n : DEFAULT_PARALLEL_AGENTS;
  }

  get huddleEnabled(): boolean {
    return this.data.huddleEnabled === true;
  }

  get codegraphEnabled(): boolean {
    return this.data.codegraphEnabled === true;
  }

  get huddleHatch(): boolean {
    return this.data.huddleHatch !== false;
  }

  get huddleHatchLimit(): number {
    const n = this.data.huddleHatchLimit;

    return Number.isInteger(n) && n >= 1 && n <= 100 ? n : DEFAULT_HATCH_LIMIT;
  }

  get computerUse(): boolean {
    return this.data.computerUse === true;
  }

  get sandbox(): SandboxConfig {
    return this.data.sandbox;
  }

  get searchProvider(): SearchProviderId {
    return this.data.searchProvider;
  }

  get searxngUrl(): string {
    return this.data.searxngUrl;
  }

  /** Main-process only. Never forwarded to the renderer. */
  getSearchKey(p: SearchProviderId): string | undefined {
    const enc = this.secrets[`search:${p}`];
    if (!enc) {
      return undefined;
    }

    try {
      return this.cipher.decrypt(enc);
    } catch {
      return undefined;
    }
  }

  setSearchKey(p: SearchProviderId, key: string) {
    if (!this.cipher.available()) {
      throw new Error(copy.system.settings.noSecureKey);
    }

    const k = key.trim();
    if (!k) {
      throw new Error(copy.system.settings.emptyKey);
    }

    this.secrets[`search:${p}`] = this.cipher.encrypt(k);
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);

    return this.public();
  }

  clearSearchKey(p: SearchProviderId) {
    delete this.secrets[`search:${p}`];
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);

    return this.public();
  }

  setSearch(patch: { provider?: SearchProviderId; searxngUrl?: string }) {
    if (patch.provider && SEARCH_PROVIDERS.some((p) => p.id === patch.provider)) {
      this.data.searchProvider = patch.provider;
    }

    if (typeof patch.searxngUrl === 'string') {
      this.data.searxngUrl = patch.searxngUrl.trim().replace(/\/+$/, '');
    }

    this.save();

    return this.public();
  }

  get contextLimits() {
    return this.data.contextLimits;
  }

  /** Set (or with 0, clear) the context window for one model. */
  setContextLimit(model: string, tokens: number) {
    const next = { ...this.data.contextLimits };
    if (tokens > 0) {
      next[model] = Math.round(tokens);
    } else {
      delete next[model];
    }

    this.data.contextLimits = next;
    this.save();

    return this.public();
  }

  /** The model's chosen variant (reasoning effort etc.); "" when the provider default applies. */
  /** Whether "provider:model" can be shown pictures. */
  seesImages(model: string): boolean {
    return seesImages(model, findModel(this.data.models, model)?.vision);
  }

  variantOf(model: string): string {
    return this.data.activeVariants[model] ?? '';
  }

  /** Set (or with "", clear) the variant of one model. Refuses a variant the model does not offer. */
  setVariant(model: string, variant: string) {
    const next = { ...this.data.activeVariants };
    if (variant && !findModel(this.data.models, model)?.variants?.includes(variant)) {
      throw new Error(copy.system.settings.noVariant(model, variant));
    }

    if (variant) {
      next[model] = variant;
    } else {
      delete next[model];
    }

    this.data.activeVariants = next;
    this.save();

    return this.public();
  }

  /** Select a model and its variant together, so the active model cannot be left behind on a variant choice. */
  selectModelVariant(model: string, variant: string) {
    const entry = findModel(this.data.models, model);
    if (!entry) {
      throw new Error(copy.system.settings.unknownModel(model));
    }

    if (variant && !entry.variants?.includes(variant)) {
      throw new Error(copy.system.settings.noVariant(model, variant));
    }

    const next = { ...this.data.activeVariants };
    if (variant) {
      next[model] = variant;
    } else {
      delete next[model];
    }

    this.data.activeModel = model;
    this.data.activeVariants = next;
    this.save();

    return this.public();
  }

  get instructions() {
    return this.data.instructions;
  }

  setInstructions(text: string) {
    if (text.length > 20_000) {
      throw new Error(copy.system.settings.instructionsLimit);
    }

    this.data.instructions = text;
    this.save();

    return this.public();
  }

  get profile(): Profile {
    return this.data.profile;
  }

  /** Values are trimmed; a blank persona name goes back to the default. */
  setProfile(patch: Partial<Profile>) {
    const p = { ...this.data.profile };
    const take = (v: unknown, max: number, label: string) => {
      const t = typeof v === 'string' ? v.trim() : '';
      if (t.length > max) {
        throw new Error(copy.system.settings.tooLong(label, max));
      }

      return t;
    };

    if (patch.personaName !== undefined) {
      p.personaName = take(patch.personaName, PROFILE_LIMITS.name, copy.system.settings.fields.name) || DEFAULT_PERSONA;
    }

    if (patch.tone !== undefined) {
      p.tone = take(patch.tone, PROFILE_LIMITS.tone, copy.system.settings.fields.tone);
    }

    if (patch.userName !== undefined) {
      p.userName = take(patch.userName, PROFILE_LIMITS.name, copy.system.settings.fields.yourName);
    }

    this.data.profile = p;
    this.save();

    return this.public();
  }

  finishOnboarding() {
    this.data.onboarded = true;
    this.save();

    return this.public();
  }

  /** Shows the welcome dialog again. Nothing else is reset. */
  restartOnboarding() {
    this.data.onboarded = false;
    this.save();

    return this.public();
  }

  get disabledSkills() {
    return this.data.disabledSkills;
  }

  setDisabledSkills(ids: string[]) {
    this.data.disabledSkills = ids;
    this.save();
  }

  get ollamaUrl() {
    return this.data.ollamaUrl;
  }

  get workspace() {
    return this.data.workspace;
  }

  get activeModel() {
    return this.data.activeModel;
  }

  /** The model for one kind of helper work, or "" when the chat's own model should do it. */
  helperFor(role: HelperRole): string {
    return this.data.helperModels[role];
  }

  setKey(p: ProviderId, key: string) {
    return this.setCredential(p, { kind: 'apiKey', apiKey: key });
  }

  clearKey(p: ProviderId) {
    delete this.secrets[p];
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);
    this.normalize(); // its models go with it
    this.save();
    this.changed.emit();

    return this.public();
  }

  get customProviders(): CustomProvider[] {
    return this.data.customProviders;
  }

  customProvider(id: string): CustomProvider | undefined {
    return this.data.customProviders.find((c) => c.id === id);
  }

  /** Adds a user provider (an OpenAI-compatible endpoint) and stores its key. Throws with a plain message when invalid. */
  addCustomProvider(name: string, baseUrl: string, key: string): CustomProvider {
    const n = name.trim();
    if (!n) {
      throw new Error(copy.system.settings.providerName);
    }

    if (n.length > 40) {
      throw new Error(copy.system.settings.providerNameLimit);
    }

    const url = baseUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/.+/i.test(url)) {
      throw new Error(copy.system.settings.baseUrl);
    }

    if (this.data.customProviders.some((c) => c.baseUrl.toLowerCase() === url.toLowerCase() && c.name.toLowerCase() === n.toLowerCase())) {
      throw new Error(copy.system.settings.providerExists);
    }

    if (!this.cipher.available()) {
      throw new Error(copy.system.settings.noSecureKey);
    }

    const k = key.trim();
    if (!k) {
      throw new Error(copy.system.settings.emptyKey);
    }

    const id = `custom-${randomBytes(6).toString('hex')}`;
    this.secrets[id] = this.cipher.encrypt(k);
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);
    this.data.customProviders = [...this.data.customProviders, { id, name: n, baseUrl: url }];
    this.normalize();
    this.save();
    this.changed.emit();

    return { id, name: n, baseUrl: url };
  }

  /** Removes a user provider: the entry, its key, and its models (normalize drops the rest). */
  removeCustomProvider(id: string) {
    this.data.customProviders = this.data.customProviders.filter((c) => c.id !== id);
    delete this.secrets[id];
    writeAtomic(this.kFile, JSON.stringify(this.secrets), 0o600);
    this.normalize();
    this.save();
    this.changed.emit();

    return this.public();
  }

  update(patch: SettingsPatch) {
    if (patch.activeModel) {
      this.data.activeModel = patch.activeModel;
    }

    if (patch.helperModels) {
      const next = { ...this.data.helperModels };
      for (const role of HELPER_ROLES) {
        const v = patch.helperModels[role];
        if (typeof v === 'string' && (v === '' || findModel(this.data.models, v))) {
          next[role] = v;
        }
      }

      this.data.helperModels = next;
    }

    if (patch.permissionMode && ['ask', 'edits', 'auto'].includes(patch.permissionMode)) {
      this.data.permissionMode = patch.permissionMode;
    }

    if (patch.sandbox) {
      this.data.sandbox = {
        enabled: typeof patch.sandbox.enabled === 'boolean' ? patch.sandbox.enabled : this.data.sandbox.enabled,
        network: typeof patch.sandbox.network === 'boolean' ? patch.sandbox.network : this.data.sandbox.network,
        registries: typeof patch.sandbox.registries === 'boolean' ? patch.sandbox.registries : this.data.sandbox.registries
      };
    }

    if (
      typeof patch.huddleBudget === 'number' &&
      Number.isFinite(patch.huddleBudget) &&
      (patch.huddleBudget >= 100_000 || patch.huddleBudget === UNLIMITED_BUDGET)
    ) {
      this.data.huddleBudget = Math.round(patch.huddleBudget);
    }

    if (
      typeof patch.maxParallelAgents === 'number' &&
      Number.isInteger(patch.maxParallelAgents) &&
      patch.maxParallelAgents >= PARALLEL_AGENTS_RANGE.min &&
      patch.maxParallelAgents <= PARALLEL_AGENTS_RANGE.max
    ) {
      this.data.maxParallelAgents = patch.maxParallelAgents;
    }

    if (typeof patch.huddleEnabled === 'boolean') {
      this.data.huddleEnabled = patch.huddleEnabled;
    }

    if (typeof patch.codegraphEnabled === 'boolean') {
      this.data.codegraphEnabled = patch.codegraphEnabled;
    }

    const hatch = typeof patch.huddleHatch === 'boolean' && patch.huddleHatch !== this.huddleHatch;
    if (typeof patch.huddleHatch === 'boolean') {
      this.data.huddleHatch = patch.huddleHatch;
    }

    if (
      typeof patch.huddleHatchLimit === 'number' &&
      Number.isInteger(patch.huddleHatchLimit) &&
      patch.huddleHatchLimit >= 1 &&
      patch.huddleHatchLimit <= 100
    ) {
      this.data.huddleHatchLimit = patch.huddleHatchLimit;
    }

    const computer = typeof patch.computerUse === 'boolean' && patch.computerUse !== this.data.computerUse;
    if (computer) {
      this.data.computerUse = patch.computerUse!;
    }

    this.normalize();
    this.save();
    // It changes which tools an agent is built with, so built agents are dropped.
    if (computer || hatch) {
      this.changed.emit();
    }

    return this.public();
  }

  setWorkspace(path: string | null) {
    this.data.workspace = path;
    if (path) {
      this.data.recents = [path, ...this.data.recents.filter((r) => r !== path)].slice(0, 8);
    }

    this.save();

    return this.public();
  }

  public(): PublicSettings {
    const providers = this.providersMeta();
    const keys = Object.fromEntries([
      ...providers.map((p) => [p.id, !!this.secrets[p.id]]),
      ...this.data.customProviders.map((c) => [c.id, !!this.secrets[c.id]])
    ]) as Record<string, boolean>;
    const authStatus: Record<string, ProviderAuthStatus> = {};
    for (const p of providers) {
      if (isUrlOnly(p)) {
        const connected = this.data.models.some((m) => m.provider === p.id);
        authStatus[p.id] = { connected, ...(connected ? { method: 'url' as const } : {}) };
        continue;
      }

      const cred = this.getCredential(p.id);
      if (!cred) {
        authStatus[p.id] = { connected: false };
      } else if (cred.kind === 'oauth') {
        authStatus[p.id] = {
          connected: true,
          method: 'oauth',
          ...(cred.account ? { account: cred.account } : {}),
          ...(cred.needsReauth ? { needsReauth: true } : {})
        };
      } else {
        authStatus[p.id] = { connected: true, method: 'apiKey' };
      }
    }

    for (const c of this.data.customProviders) {
      authStatus[c.id] = { connected: !!this.secrets[c.id], ...(this.secrets[c.id] ? { method: 'apiKey' as const } : {}) };
    }

    const searchKeys = Object.fromEntries(SEARCH_PROVIDERS.map((p) => [p.id, !!this.secrets[`search:${p.id}`]])) as Record<SearchProviderId, boolean>;
    const { disabledSkills: _d, searchProvider, searxngUrl, ...visible } = this.data;
    const sb = this.sandboxInfo();

    return {
      providers,
      keys,
      authStatus,
      ...visible,
      search: { provider: searchProvider, searxngUrl, keys: searchKeys },
      sandboxAvailable: sb.available,
      sandboxLabel: sb.label,
      encryptionAvailable: this.cipher.available()
    };
  }
}
