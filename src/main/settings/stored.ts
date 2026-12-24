import {
  type CustomProvider,
  type HelperModels,
  type ModelEntry,
  type Orchestrator,
  type Profile,
  type SearchProviderId,
  DEFAULT_PERSONA,
  ORCHESTRATOR_OFF
} from '../../shared/ipc';
import type { ComputerMode } from '../../shared/computer';
import { readJson } from '../json-file';
import type { PermissionMode, SandboxConfig } from '../../shared/events';
import { DEFAULT_BUDGET_TOKENS, DEFAULT_HATCH_LIMIT, DEFAULT_PARALLEL_AGENTS, MENTION_DEPTH_LIMIT, THREAD_MESSAGE_LIMIT } from '../../shared/huddle/hats';

/** What the settings file holds, the values it starts from, and how an old one is brought up to date. */

export interface Stored {
  ollamaUrl: string;
  /** User-added OpenAI-compatible providers. */
  customProviders: CustomProvider[];
  models: ModelEntry[];
  activeModel: string;
  /** "provider:model" for each kind of helper work; empty means the chat's own model. */
  helperModels: HelperModels;
  orchestrator: Orchestrator;
  workspace: string | null;
  recents: string[];
  /** Context window overrides by "provider:model", in tokens. */
  contextLimits: Record<string, number>;
  /** The chosen variant (reasoning effort etc.) per "provider:model". */
  activeVariants: Record<string, string>;
  permissionMode: PermissionMode;
  sandbox: SandboxConfig;
  /** Unset until the user chooses; see `Preferences.computerAccess`. */
  computerAccess?: ComputerMode;
  /** The on/off switch this setting was before. Read, never written. */
  computerUse?: boolean;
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
  /** Whether the facilitator may hatch experts of its own, kept in the chat. */
  huddleHatch: boolean;
  huddleHatchLimit: number;
  huddleThreadLimit: number;
  huddleDepthLimit: number;
}

export const DEFAULTS: Stored = {
  ollamaUrl: 'http://127.0.0.1:11434',
  customProviders: [],
  models: [], // nothing is available until a provider is connected
  activeModel: '',
  helperModels: { explore: '', research: '', quick: '' },
  orchestrator: ORCHESTRATOR_OFF,
  workspace: null,
  recents: [],
  contextLimits: {},
  activeVariants: {},
  permissionMode: 'ask',
  sandbox: { enabled: true, network: false, registries: true },
  searchProvider: 'duckduckgo',
  searxngUrl: '',
  instructions: '',
  profile: { personaName: DEFAULT_PERSONA, tone: '', userName: '' },
  disabledSkills: [],
  huddleBudget: DEFAULT_BUDGET_TOKENS,
  maxParallelAgents: DEFAULT_PARALLEL_AGENTS,
  huddleEnabled: false,
  huddleHatch: true,
  huddleHatchLimit: DEFAULT_HATCH_LIMIT,
  huddleThreadLimit: THREAD_MESSAGE_LIMIT,
  huddleDepthLimit: MENTION_DEPTH_LIMIT,
  onboarded: false
};

/** The part of the file that says what the agent's models are made from. `ProviderCatalog` changes it. */
export type CatalogState = Pick<
  Stored,
  'ollamaUrl' | 'customProviders' | 'models' | 'activeModel' | 'helperModels' | 'orchestrator' | 'contextLimits' | 'activeVariants'
>;
/** Everything else the user chose. `Preferences` changes it. */
export type PreferenceState = Omit<Stored, keyof CatalogState>;

export function readStored(file: string): Stored {
  const raw = readJson<Partial<Stored>>(file, {});
  const stored = {
    ...DEFAULTS,
    ...raw,
    sandbox: { ...DEFAULTS.sandbox, ...raw.sandbox },
    profile: { ...DEFAULTS.profile, ...raw.profile },
    orchestrator: { ...DEFAULTS.orchestrator, ...raw.orchestrator }
  };
  // Settings saved before onboarding existed belong to someone already using the app.
  if (raw.onboarded === undefined && Object.keys(raw).length > 0) {
    stored.onboarded = true;
    // 'Mempengy' was the default persona name back then.
    if (stored.profile.personaName === 'Mempengy') {
      stored.profile.personaName = DEFAULT_PERSONA;
    }
  }

  // There used to be a separate model for Code chats; it is gone, so a saved one is dropped.
  delete (stored as { codeModel?: string }).codeModel;

  return stored;
}
