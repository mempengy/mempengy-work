import { type Profile, type SearchProviderId, type SettingsPatch, DEFAULT_PERSONA, PROFILE_LIMITS, SEARCH_PROVIDERS } from '../../shared/ipc';
import { DEFAULT_PARALLEL_AGENTS, PARALLEL_AGENTS_RANGE } from '../../shared/parallel-agents';
import { COMPUTER_MODES, type ComputerMode } from '../../shared/computer';
import { copy } from '../../themes/active';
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

  /** Asks unless the user chose otherwise. Whoever had switched computer use on keeps not being asked. */
  get computerAccess(): ComputerMode {
    return this.state.computerAccess ?? (this.state.computerUse === true ? 'always' : 'ask');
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

    if (patch.computerAccess && COMPUTER_MODES.includes(patch.computerAccess)) {
      state.computerAccess = patch.computerAccess;
    }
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

  setSearch(patch: { provider?: SearchProviderId; searxngUrl?: string }) {
    if (patch.provider && SEARCH_PROVIDERS.some((provider) => provider.id === patch.provider)) {
      this.state.searchProvider = patch.provider;
    }

    if (typeof patch.searxngUrl === 'string') {
      this.state.searxngUrl = patch.searxngUrl.trim().replace(/\/+$/, '');
    }
  }

  setWorkspace(path: string | null) {
    this.state.workspace = path;
    if (path) {
      this.state.recents = [path, ...this.state.recents.filter((recent) => recent !== path)].slice(0, RECENT_WORKSPACES);
    }
  }
}
