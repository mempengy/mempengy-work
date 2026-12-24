import { type Profile, type SearchProviderId, type SettingsPatch, DEFAULT_PERSONA, PROFILE_LIMITS, SEARCH_PROVIDERS } from '../../shared/ipc';
import {
  DEFAULT_BUDGET_TOKENS,
  DEFAULT_HATCH_LIMIT,
  DEFAULT_PARALLEL_AGENTS,
  DEPTH_LIMIT_RANGE,
  MENTION_DEPTH_LIMIT,
  PARALLEL_AGENTS_RANGE,
  THREAD_LIMIT_RANGE,
  THREAD_MESSAGE_LIMIT,
  UNLIMITED_BUDGET
} from '../../shared/huddle/hats';
import { COMPUTER_MODES, type ComputerMode } from '../../shared/computer';
import { copy } from '../../themes/active';
import type { PreferenceState } from './stored';

const MIN_BUDGET_TOKENS = 100_000;
const HATCH_LIMIT_RANGE = { min: 1, max: 100 };
const RECENT_WORKSPACES = 8;

const isWholeNumberWithin = (value: unknown, { min, max }: { min: number; max: number }): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const isBudget = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && (value >= MIN_BUDGET_TOKENS || value === UNLIMITED_BUDGET);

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

  get huddleBudget(): number {
    const { huddleBudget } = this.state;

    return isBudget(huddleBudget) ? Math.round(huddleBudget) : DEFAULT_BUDGET_TOKENS;
  }

  get maxParallelAgents(): number {
    const { maxParallelAgents } = this.state;

    return isWholeNumberWithin(maxParallelAgents, PARALLEL_AGENTS_RANGE) ? maxParallelAgents : DEFAULT_PARALLEL_AGENTS;
  }

  get huddleEnabled(): boolean {
    return this.state.huddleEnabled === true;
  }

  get huddleHatch(): boolean {
    return this.state.huddleHatch !== false;
  }

  get huddleHatchLimit(): number {
    const { huddleHatchLimit } = this.state;

    return isWholeNumberWithin(huddleHatchLimit, HATCH_LIMIT_RANGE) ? huddleHatchLimit : DEFAULT_HATCH_LIMIT;
  }

  get huddleThreadLimit(): number {
    const { huddleThreadLimit } = this.state;

    return isWholeNumberWithin(huddleThreadLimit, THREAD_LIMIT_RANGE) ? huddleThreadLimit : THREAD_MESSAGE_LIMIT;
  }

  get huddleDepthLimit(): number {
    const { huddleDepthLimit } = this.state;

    return isWholeNumberWithin(huddleDepthLimit, DEPTH_LIMIT_RANGE) ? huddleDepthLimit : MENTION_DEPTH_LIMIT;
  }

  /** Asks unless the user chose otherwise. Whoever had switched computer use on keeps not being asked. */
  get computerAccess(): ComputerMode {
    return this.state.computerAccess ?? (this.state.computerUse === true ? 'always' : 'ask');
  }

  /** Returns whether the change decides which tools an agent is built with. */
  update(patch: SettingsPatch): boolean {
    const { huddleHatch } = this;
    const { state } = this;
    if (patch.permissionMode && ['ask', 'edits', 'auto'].includes(patch.permissionMode)) {
      state.permissionMode = patch.permissionMode;
    }

    if (patch.sandbox) {
      this.updateSandbox(patch.sandbox);
    }

    this.updateLimits(patch);
    for (const name of ['huddleEnabled', 'huddleHatch'] as const) {
      const isOn = patch[name];
      if (typeof isOn === 'boolean') {
        state[name] = isOn;
      }
    }

    if (patch.computerAccess && COMPUTER_MODES.includes(patch.computerAccess)) {
      state.computerAccess = patch.computerAccess;
    }

    return this.huddleHatch !== huddleHatch;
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

  /** The numbers, each kept only when it is within its range. */
  private updateLimits({ huddleBudget, maxParallelAgents, huddleHatchLimit, huddleThreadLimit, huddleDepthLimit }: SettingsPatch) {
    if (isBudget(huddleBudget)) {
      this.state.huddleBudget = Math.round(huddleBudget);
    }

    if (isWholeNumberWithin(maxParallelAgents, PARALLEL_AGENTS_RANGE)) {
      this.state.maxParallelAgents = maxParallelAgents;
    }

    if (isWholeNumberWithin(huddleHatchLimit, HATCH_LIMIT_RANGE)) {
      this.state.huddleHatchLimit = huddleHatchLimit;
    }

    if (isWholeNumberWithin(huddleThreadLimit, THREAD_LIMIT_RANGE)) {
      this.state.huddleThreadLimit = huddleThreadLimit;
    }

    if (isWholeNumberWithin(huddleDepthLimit, DEPTH_LIMIT_RANGE)) {
      this.state.huddleDepthLimit = huddleDepthLimit;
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
