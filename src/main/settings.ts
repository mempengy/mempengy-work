import { type Profile, type SettingsPatch, DEFAULT_PERSONA, HELPER_ROLES, PROFILE_LIMITS } from '../shared/ipc';
import { PARALLEL_AGENTS_RANGE, UNLIMITED_BUDGET } from '../shared/huddle/hats';
import { copy } from '../themes/active';
import { findModel } from '../shared/model-ref';
import { ProviderSettings } from './settings-providers';

export { type Cipher, type ProviderCredential } from './settings-stored';

const isWholeNumberWithin = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

export class Settings extends ProviderSettings {
  setInstructions(text: string) {
    if (text.length > 20_000) {
      throw new Error(copy.system.settings.instructionsLimit);
    }

    this.stored.instructions = text;
    this.save();

    return this.public();
  }

  /** Values are trimmed; a blank persona name goes back to the default. */
  setProfile(patch: Partial<Profile>) {
    const profile = { ...this.stored.profile };
    const take = (value: unknown, max: number, label: string) => {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (trimmed.length > max) {
        throw new Error(copy.system.settings.tooLong(label, max));
      }

      return trimmed;
    };

    if (patch.personaName !== undefined) {
      profile.personaName = take(patch.personaName, PROFILE_LIMITS.name, copy.system.settings.fields.name) || DEFAULT_PERSONA;
    }

    if (patch.tone !== undefined) {
      profile.tone = take(patch.tone, PROFILE_LIMITS.tone, copy.system.settings.fields.tone);
    }

    if (patch.userName !== undefined) {
      profile.userName = take(patch.userName, PROFILE_LIMITS.name, copy.system.settings.fields.yourName);
    }

    this.stored.profile = profile;
    this.save();

    return this.public();
  }

  finishOnboarding() {
    this.stored.onboarded = true;
    this.save();

    return this.public();
  }

  /** Shows the welcome dialog again. Nothing else is reset. */
  restartOnboarding() {
    this.stored.onboarded = false;
    this.save();

    return this.public();
  }

  setDisabledSkills(ids: string[]) {
    this.stored.disabledSkills = ids;
    this.save();
  }

  update(patch: SettingsPatch) {
    if (patch.activeModel) {
      this.stored.activeModel = patch.activeModel;
    }

    if (patch.helperModels) {
      this.applyHelperModels(patch.helperModels);
    }

    if (patch.permissionMode && ['ask', 'edits', 'auto'].includes(patch.permissionMode)) {
      this.stored.permissionMode = patch.permissionMode;
    }

    if (patch.sandbox) {
      this.applySandbox(patch.sandbox);
    }

    this.applyLimits(patch);
    if (typeof patch.huddleEnabled === 'boolean') {
      this.stored.huddleEnabled = patch.huddleEnabled;
    }

    if (typeof patch.codegraphEnabled === 'boolean') {
      this.stored.codegraphEnabled = patch.codegraphEnabled;
    }

    const isHatchChanged = typeof patch.huddleHatch === 'boolean' && patch.huddleHatch !== this.huddleHatch;
    if (typeof patch.huddleHatch === 'boolean') {
      this.stored.huddleHatch = patch.huddleHatch;
    }

    const isComputerChanged = typeof patch.computerUse === 'boolean' && patch.computerUse !== this.stored.computerUse;
    if (isComputerChanged) {
      this.stored.computerUse = patch.computerUse!;
    }

    this.normalize();
    this.save();
    // It changes which tools an agent is built with, so built agents are dropped.
    if (isComputerChanged || isHatchChanged) {
      this.changed.emit();
    }

    return this.public();
  }

  private applyHelperModels(helperModels: NonNullable<SettingsPatch['helperModels']>) {
    const next = { ...this.stored.helperModels };
    for (const role of HELPER_ROLES) {
      const ref = helperModels[role];
      if (typeof ref === 'string' && (ref === '' || findModel(this.stored.models, ref))) {
        next[role] = ref;
      }
    }

    this.stored.helperModels = next;
  }

  private applySandbox(sandbox: NonNullable<SettingsPatch['sandbox']>) {
    const flag = (value: unknown, kept: boolean) => (typeof value === 'boolean' ? value : kept);
    this.stored.sandbox = {
      enabled: flag(sandbox.enabled, this.stored.sandbox.enabled),
      network: flag(sandbox.network, this.stored.sandbox.network),
      registries: flag(sandbox.registries, this.stored.sandbox.registries)
    };
  }

  /** The numbers, each kept only when it is within its range. */
  private applyLimits({ huddleBudget, maxParallelAgents, huddleHatchLimit }: SettingsPatch) {
    if (typeof huddleBudget === 'number' && Number.isFinite(huddleBudget) && (huddleBudget >= 100_000 || huddleBudget === UNLIMITED_BUDGET)) {
      this.stored.huddleBudget = Math.round(huddleBudget);
    }

    if (isWholeNumberWithin(maxParallelAgents, PARALLEL_AGENTS_RANGE.min, PARALLEL_AGENTS_RANGE.max)) {
      this.stored.maxParallelAgents = maxParallelAgents;
    }

    if (isWholeNumberWithin(huddleHatchLimit, 1, 100)) {
      this.stored.huddleHatchLimit = huddleHatchLimit;
    }
  }

  setWorkspace(path: string | null) {
    this.stored.workspace = path;
    if (path) {
      this.stored.recents = [path, ...this.stored.recents.filter((recent) => recent !== path)].slice(0, 8);
    }

    this.save();

    return this.public();
  }
}
