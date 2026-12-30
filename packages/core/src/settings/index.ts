import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { CustomProvider, HelperRole, ModelEntry, Profile, ProviderId, ProviderMeta, PublicSettings, SettingsPatch } from '@mempengy/shared/ipc';
import { findModel } from '@mempengy/shared/model-ref';
import { seesImages } from '@mempengy/shared/vision';
import { Changed } from '../changes';
import { DISK_FILES, type TextFiles } from '../json-file';
import { Preferences } from './preferences';
import { ProviderCatalog } from './provider-catalog';
import { publicSettings } from './public';
import {
  featureSecret,
  registrationSecret,
  SecretStore,
  type FeatureSecrets,
  type Cipher,
  type OAuthRegistration,
  type ProviderCredential,
  type SecretStorage
} from './secrets';
import { completeStored, readStored, readStoredIfWhole, type Stored } from './stored';

export type { Cipher, OAuthRegistration, ProviderCredential, SecretStorage } from './secrets';

/** Direct object-level backing for `Settings`, avoiding virtual-file serialization when stored in database rows. */
export interface SettingsStorage {
  readSettings(): Partial<Stored> | undefined;
  writeSettings(stored: Stored): void;
  secrets: SecretStorage;
}

const isSettingsStorage = (location: string | { dir: string; files: TextFiles } | SettingsStorage): location is SettingsStorage =>
  typeof location === 'object' && 'readSettings' in location;

/**
 * The app's settings, over three parts that each know their own rules: the secrets, the provider catalog and the preferences. This
 * class saves what a part changed, says when the agent's models or tools are different, and answers with what the window is shown.
 */
export class Settings {
  /** Credentials, providers and model lists: what the agent's models are made from. */
  readonly changed = new Changed();
  /** Anything was written to the settings or secrets files, whether or not what the agent is built from changed. */
  readonly persisted = new Changed();

  private readonly storage: { read(): Stored | undefined; write(stored: Stored): void };
  private stored: Stored;
  private secrets: SecretStore;
  private catalog: ProviderCatalog;
  private preferences: Preferences;

  constructor(
    /** The settings folder, a `TextFiles` view, or a direct object-level `SettingsStorage`. */
    location: string | { dir: string; files: TextFiles } | SettingsStorage,
    cipher: Cipher,
    private sandboxInfo: () => { available: boolean; label: string | null } = () => ({ available: false, label: null }),
    providersMeta: () => ProviderMeta[] = () => []
  ) {
    if (isSettingsStorage(location)) {
      this.storage = {
        read: () => {
          const raw = location.readSettings();

          return raw ? completeStored(raw) : undefined;
        },
        write: (stored) => location.writeSettings(stored)
      };
      this.stored = completeStored(location.readSettings() ?? {});
      this.secrets = new SecretStore(location.secrets, cipher);
    } else {
      const { dir, files } = typeof location === 'string' ? { dir: location, files: DISK_FILES } : location;
      if (files === DISK_FILES) {
        mkdirSync(dir, { recursive: true });
      }

      const file = join(dir, 'settings.json');
      this.storage = {
        read: () => readStoredIfWhole(file, files.read),
        write: (stored) => files.write(file, JSON.stringify(stored, null, 2))
      };
      this.stored = readStored(file, files.read);
      this.secrets = new SecretStore(join(dir, 'secrets.json'), cipher, files);
    }

    this.secrets.onSaved = () => this.persisted.emit();
    this.catalog = new ProviderCatalog(this.stored, this.secrets, providersMeta);
    this.preferences = new Preferences(this.stored);
    this.catalog.normalize();
  }

  /**
   * Reads the files again, in place: another server on the same files changed them. Whoever holds this object sees the new values, and
   * `sessionModel`, `sessionVariant` and the listeners stay. `changed` fires once if anything differs; `persisted` does not, which
   * would send the change back. Every setter writes before it returns, so there is no write of this object's own waiting to be lost.
   * A file that is missing or half written leaves what was read from it before.
   */
  reload(): void {
    const before = structuredClone(this.stored);
    const haveSecretsChanged = this.secrets.reload();
    const stored = this.storage.read();
    if (stored) {
      // The catalog and the preferences hold this same object, so its fields are replaced and not the object.
      for (const field of Object.keys(this.stored)) {
        delete (this.stored as unknown as Record<string, unknown>)[field];
      }

      Object.assign(this.stored, stored);
    }

    this.catalog.normalize();
    if (haveSecretsChanged || !isDeepStrictEqual(before, this.stored)) {
      this.changed.emit();
    }
  }

  public(): PublicSettings {
    return publicSettings({ stored: this.stored, secrets: this.secrets, catalog: this.catalog, preferences: this.preferences, sandbox: this.sandboxInfo() });
  }

  private save(): PublicSettings {
    this.storage.write(this.stored);
    this.persisted.emit();

    return this.public();
  }

  private saveAndAnnounce(): PublicSettings {
    this.save();
    this.changed.emit();

    return this.public();
  }

  // ---- Keys and sign-ins ----

  /** Main-process only. The decoded credential (API key or OAuth token bundle). Never forwarded to the renderer. */
  getCredential(provider: string): ProviderCredential | undefined {
    return this.secrets.credential(provider);
  }

  setCredential(provider: ProviderId, credential: ProviderCredential) {
    this.secrets.setCredential(provider, credential);
    this.changed.emit();

    return this.public();
  }

  /** Main-process only. What a provider issued to this install at sign-in (client id, host id, identity token). It is kept when the user signs out. */
  getRegistration(provider: string): OAuthRegistration | undefined {
    const raw = this.secrets.key(registrationSecret(provider));
    if (!raw) {
      return undefined;
    }

    try {
      const parsed = JSON.parse(raw) as Partial<OAuthRegistration>;

      return typeof parsed.hostId === 'string' && parsed.hostId ? (parsed as OAuthRegistration) : undefined;
    } catch {
      return undefined;
    }
  }

  setRegistration(provider: string, registration: OAuthRegistration) {
    this.secrets.setKey(registrationSecret(provider), JSON.stringify(registration));
  }

  /** Main-process only. The bearer/API token for a provider, whether it came from an API key or OAuth. */
  getKey(provider: string): string | undefined {
    const credential = this.secrets.credential(provider);

    return credential?.kind === 'oauth' ? credential.accessToken : credential?.apiKey;
  }

  setKey(provider: ProviderId, key: string) {
    return this.setCredential(provider, { kind: 'apiKey', apiKey: key });
  }

  clearKey(provider: ProviderId) {
    this.secrets.remove(provider);
    this.catalog.normalize(); // its models go with it

    return this.saveAndAnnounce();
  }

  /** Flags (or clears) `needsReauth` on an existing OAuth credential without dropping metadata. */
  setNeedsReauth(provider: ProviderId, needsReauth: boolean) {
    const credential = this.secrets.credential(provider);
    if (credential?.kind !== 'oauth' || !!credential.needsReauth === needsReauth) {
      return this.public();
    }

    return this.setCredential(provider, { ...credential, needsReauth });
  }

  /** A feature's own keys, kept encrypted beside the providers' and named `contrib:<feature>:<name>`. Main-process only. */
  featureSecrets(feature: string): FeatureSecrets {
    const idOf = (name: string) => featureSecret(feature, name);

    return {
      get: (name) => this.secrets.key(idOf(name)),
      has: (name) => this.secrets.has(idOf(name)),
      set: (name, value) => this.secrets.setKey(idOf(name), value),
      remove: (name) => this.secrets.remove(idOf(name))
    };
  }

  // ---- Providers and models ----

  get ollamaUrl() {
    return this.stored.ollamaUrl;
  }

  sessionModel?: () => string | undefined;
  /** The variant a model runs on for this session, when the session chose one: it wins over the stored one. */
  sessionVariant?: (model: string) => string | undefined;

  get activeModel() {
    return this.sessionModel?.() ?? this.stored.activeModel;
  }

  get orchestrator() {
    return this.sessionModel?.() ? { ...this.stored.orchestrator, isOn: false } : this.stored.orchestrator;
  }

  get contextLimits() {
    return this.stored.contextLimits;
  }

  get customProviders(): CustomProvider[] {
    return this.stored.customProviders;
  }

  customProvider(id: string): CustomProvider | undefined {
    return this.catalog.customProvider(id);
  }

  connectedProviders(): string[] {
    return this.catalog.connected();
  }

  /** The model for one kind of helper work, or "" when the chat's own model should do it. */
  helperFor(role: HelperRole): string {
    return this.stored.helperModels[role];
  }

  /** The model's chosen variant (reasoning effort etc.); "" when the provider default applies. */
  variantOf(model: string): string {
    return this.sessionVariant?.(model) ?? this.stored.activeVariants[model] ?? '';
  }

  /** Whether "provider:model" can be shown pictures. */
  seesImages(model: string): boolean {
    return seesImages(model, findModel(this.stored.models, model)?.vision);
  }

  setProviderModels(provider: string, entries: Omit<ModelEntry, 'provider'>[]) {
    this.catalog.setModels(provider, entries);

    return this.saveAndAnnounce();
  }

  setOllamaUrl(url: string) {
    this.catalog.setOllamaUrl(url);
    this.saveAndAnnounce();
  }

  /** Adds a user provider and stores its key. Throws with a plain message, and saves nothing, when either is invalid. */
  addCustomProvider(name: string, baseUrl: string, key: string): CustomProvider {
    const provider = this.catalog.newCustomProvider(name, baseUrl);
    this.secrets.setKey(provider.id, key);
    this.catalog.addCustomProvider(provider);
    this.saveAndAnnounce();

    return provider;
  }

  /** Adds a user provider as another copy of these settings made it, with the same id. */
  putCustomProvider(provider: CustomProvider, key: string) {
    this.secrets.setKey(provider.id, key);
    if (!this.catalog.customProvider(provider.id)) {
      this.catalog.addCustomProvider(provider);
    }

    return this.saveAndAnnounce();
  }

  /** Removes a user provider: the entry, its key and its models. */
  removeCustomProvider(id: string) {
    this.secrets.remove(id);
    this.catalog.removeCustomProvider(id);

    return this.saveAndAnnounce();
  }

  setContextLimit(model: string, tokens: number) {
    this.catalog.setContextLimit(model, tokens);

    return this.save();
  }

  setVariant(model: string, variant: string) {
    this.catalog.setVariant(model, variant);

    return this.save();
  }

  selectModelVariant(model: string, variant: string) {
    this.catalog.selectModelVariant(model, variant);

    return this.save();
  }

  // ---- Preferences ----

  get permissionMode() {
    return this.stored.permissionMode;
  }

  get sandbox() {
    return this.stored.sandbox;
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

  get workspace() {
    return this.stored.workspace;
  }

  get maxParallelAgents() {
    return this.preferences.maxParallelAgents;
  }

  update(patch: SettingsPatch) {
    this.catalog.update(patch);
    this.preferences.update(patch);

    return this.save();
  }

  setInstructions(text: string) {
    this.preferences.setInstructions(text);

    return this.save();
  }

  setProfile(patch: Partial<Profile>) {
    this.preferences.setProfile(patch);

    return this.save();
  }

  finishOnboarding() {
    this.preferences.setOnboarded(true);

    return this.save();
  }

  /** Shows the welcome dialog again. Nothing else is reset. */
  restartOnboarding() {
    this.preferences.setOnboarded(false);

    return this.save();
  }

  setDisabledSkills(ids: string[]) {
    this.preferences.setDisabledSkills(ids);
    this.save();
  }

  setWorkspace(path: string | null) {
    this.preferences.setWorkspace(path);

    return this.save();
  }
}
