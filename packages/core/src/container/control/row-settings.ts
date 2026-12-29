// The user's settings as the control plane's handlers hold them: read from the copy of the documents, and each change made again on what
// the rows hold, inside their lock. Nothing is written that the change did not ask for, and what another server changed stays.
import type { ModelProvider } from '../../agent/providers/types';
import type { CustomProvider, ModelEntry, Profile, ProviderId, SettingsPatch } from '@mempengy/shared/ipc';
import { Settings, type Cipher, type OAuthRegistration, type ProviderCredential } from '../../settings';
import type { FeatureSecrets } from '../../settings/secrets';
import type { DocumentCopy } from './document-copy';
import { DOCUMENTS_DIR, type UserDocuments } from './documents';
import { openSettings, providerMetas } from './user-settings';

export class RowSettings extends Settings {
  /** A change made of other changes is saved once, as the whole. */
  private depth = 0;

  constructor(
    private readonly copy: DocumentCopy,
    private readonly persist: (change: (settings: Settings) => unknown) => Promise<unknown>,
    cipher: Cipher,
    contributed: readonly ModelProvider[]
  ) {
    super({ dir: DOCUMENTS_DIR, files: copy.scratch }, cipher, undefined, providerMetas(contributed));
  }

  static open(
    documents: UserDocuments,
    { copy, ownerId, cipher, contributed }: { copy: DocumentCopy; ownerId: string; cipher: Cipher; contributed: readonly ModelProvider[] }
  ): RowSettings {
    const save = (change: (settings: Settings) => unknown) => documents.update(ownerId, (files) => void change(openSettings(files, cipher, contributed)));

    return new RowSettings(copy, save, cipher, contributed);
  }

  /** Does it here, and puts it on its way to the rows. What throws here is not sent. */
  private change<Result>(here: () => Result, again: (settings: Settings) => unknown): Result {
    this.depth++;
    let result: Result;
    try {
      result = here();
    } finally {
      this.depth--;
    }

    if (!this.depth) {
      this.copy.add(() => this.persist(again));
    }

    return result;
  }

  override setCredential(provider: ProviderId, credential: ProviderCredential) {
    return this.change(
      () => super.setCredential(provider, credential),
      (settings) => settings.setCredential(provider, credential)
    );
  }

  override setRegistration(provider: string, registration: OAuthRegistration) {
    this.change(
      () => super.setRegistration(provider, registration),
      (settings) => settings.setRegistration(provider, registration)
    );
  }

  override clearKey(provider: ProviderId) {
    return this.change(
      () => super.clearKey(provider),
      (settings) => settings.clearKey(provider)
    );
  }

  override setNeedsReauth(provider: ProviderId, needsReauth: boolean) {
    return this.change(
      () => super.setNeedsReauth(provider, needsReauth),
      (settings) => settings.setNeedsReauth(provider, needsReauth)
    );
  }

  override featureSecrets(feature: string): FeatureSecrets {
    const here = super.featureSecrets(feature);

    return {
      get: (name) => here.get(name),
      has: (name) => here.has(name),
      set: (name, value) =>
        this.change(
          () => here.set(name, value),
          (settings) => settings.featureSecrets(feature).set(name, value)
        ),
      remove: (name) =>
        this.change(
          () => here.remove(name),
          (settings) => settings.featureSecrets(feature).remove(name)
        )
    };
  }

  override setProviderModels(provider: string, entries: Omit<ModelEntry, 'provider'>[]) {
    return this.change(
      () => super.setProviderModels(provider, entries),
      (settings) => settings.setProviderModels(provider, entries)
    );
  }

  override setOllamaUrl(url: string) {
    this.change(
      () => super.setOllamaUrl(url),
      (settings) => settings.setOllamaUrl(url)
    );
  }

  override addCustomProvider(name: string, baseUrl: string, key: string): CustomProvider {
    let made: CustomProvider | undefined;

    return this.change(
      () => (made = super.addCustomProvider(name, baseUrl, key)),
      (settings) => settings.putCustomProvider(made!, key)
    );
  }

  override removeCustomProvider(id: string) {
    return this.change(
      () => super.removeCustomProvider(id),
      (settings) => settings.removeCustomProvider(id)
    );
  }

  override setContextLimit(model: string, tokens: number) {
    return this.change(
      () => super.setContextLimit(model, tokens),
      (settings) => settings.setContextLimit(model, tokens)
    );
  }

  override setVariant(model: string, variant: string) {
    return this.change(
      () => super.setVariant(model, variant),
      (settings) => settings.setVariant(model, variant)
    );
  }

  override selectModelVariant(model: string, variant: string) {
    return this.change(
      () => super.selectModelVariant(model, variant),
      (settings) => settings.selectModelVariant(model, variant)
    );
  }

  override update(patch: SettingsPatch) {
    return this.change(
      () => super.update(patch),
      (settings) => settings.update(patch)
    );
  }

  override setInstructions(text: string) {
    return this.change(
      () => super.setInstructions(text),
      (settings) => settings.setInstructions(text)
    );
  }

  override setProfile(patch: Partial<Profile>) {
    return this.change(
      () => super.setProfile(patch),
      (settings) => settings.setProfile(patch)
    );
  }

  override finishOnboarding() {
    return this.change(
      () => super.finishOnboarding(),
      (settings) => settings.finishOnboarding()
    );
  }

  override restartOnboarding() {
    return this.change(
      () => super.restartOnboarding(),
      (settings) => settings.restartOnboarding()
    );
  }

  override setDisabledSkills(ids: string[]) {
    this.change(
      () => super.setDisabledSkills(ids),
      (settings) => settings.setDisabledSkills(ids)
    );
  }

  override setWorkspace(path: string | null) {
    return this.change(
      () => super.setWorkspace(path),
      (settings) => settings.setWorkspace(path)
    );
  }
}
