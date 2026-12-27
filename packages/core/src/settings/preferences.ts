import { type Profile, type SettingsPatch, DEFAULT_PERSONA, PROFILE_LIMITS } from '@mempengy/shared/ipc';
import { DEFAULT_PARALLEL_AGENTS, PARALLEL_AGENTS_RANGE } from '@mempengy/shared/parallel-agents';
import { copy } from '@mempengy/themes/active';
import type { PreferenceState } from './stored';

const RECENT_WORKSPACES = 8;

const isWholeNumberWithin = (value: unknown, { min, max }: { min: number; max: number }): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

function trimmedWithin(value: unknown, max: number, label: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length > max) {
    throw new Error(copy.system.settings.tooLong(label, max));
  }

  return trimmed;
}

/** What the user chose about how the app and its agents behave. A number the file holds that is out of range reads as the default. */
export class Preferences {
  constructor(private state: PreferenceState) {}

  get maxParallelAgents(): number {
    const { maxParallelAgents } = this.state;

    return isWholeNumberWithin(maxParallelAgents, PARALLEL_AGENTS_RANGE) ? maxParallelAgents : DEFAULT_PARALLEL_AGENTS;
  }

  update(patch: SettingsPatch) {
    const { state } = this;
    if (patch.permissionMode && ['ask', 'edits', 'auto'].includes(patch.permissionMode)) {
      state.permissionMode = patch.permissionMode;
    }

    if (patch.sandbox) {
      this.updateSandbox(patch.sandbox);
    }

    this.updateLimits(patch);
  }

  private updateSandbox(patch: NonNullable<SettingsPatch['sandbox']>) {
    const { sandbox } = this.state;
    const flag = (value: unknown, kept: boolean) => (typeof value === 'boolean' ? value : kept);
    this.state.sandbox = {
      enabled: flag(patch.enabled, sandbox.enabled),
      network: flag(patch.network, sandbox.network),
      registries: flag(patch.registries, sandbox.registries ?? true)
    };
  }

  private updateLimits({ maxParallelAgents }: SettingsPatch) {
    if (isWholeNumberWithin(maxParallelAgents, PARALLEL_AGENTS_RANGE)) {
      this.state.maxParallelAgents = maxParallelAgents;
    }
  }

  setInstructions(text: string) {
    if (text.length > 20_000) {
      throw new Error(copy.system.settings.instructionsLimit);
    }

    this.state.instructions = text;
  }

  /** Values are trimmed; a blank persona name goes back to the default. */
  setProfile(patch: Partial<Profile>) {
    const { fields } = copy.system.settings;
    const profile = { ...this.state.profile };
    if (patch.personaName !== undefined) {
      profile.personaName = trimmedWithin(patch.personaName, PROFILE_LIMITS.name, fields.name) || DEFAULT_PERSONA;
    }

    if (patch.tone !== undefined) {
      profile.tone = trimmedWithin(patch.tone, PROFILE_LIMITS.tone, fields.tone);
    }

    if (patch.userName !== undefined) {
      profile.userName = trimmedWithin(patch.userName, PROFILE_LIMITS.name, fields.yourName);
    }

    this.state.profile = profile;
  }

  setOnboarded(isOnboarded: boolean) {
    this.state.onboarded = isOnboarded;
  }

  setDisabledSkills(ids: string[]) {
    this.state.disabledSkills = ids;
  }

  setWorkspace(path: string | null) {
    this.state.workspace = path;
    if (path) {
      this.state.recents = [path, ...this.state.recents.filter((recent) => recent !== path)].slice(0, RECENT_WORKSPACES);
    }
  }
}
