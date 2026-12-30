import {
  type CustomProvider,
  type HelperModels,
  type ModelEntry,
  type Orchestrator,
  type Profile,
  DEFAULT_PERSONA,
  ORCHESTRATOR_OFF
} from '@mempengy/shared/ipc';
import { isRecord } from '@mempengy/shared/guards';
import { readJson, type TextFiles } from '../json-file';
import { DEFAULT_PERMISSION_MODE, type PermissionMode, type SandboxConfig } from '@mempengy/shared/events';
import { DEFAULT_PARALLEL_AGENTS } from '@mempengy/shared/parallel-agents';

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
  instructions: string;
  profile: Profile;
  onboarded: boolean;
  /** Skill ids ("user:name" / "project:name") the user switched off. */
  disabledSkills: string[];
  maxParallelAgents: number;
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
  permissionMode: DEFAULT_PERMISSION_MODE,
  sandbox: { enabled: true, network: false, registries: true },
  instructions: '',
  profile: { personaName: DEFAULT_PERSONA, tone: '', userName: '' },
  disabledSkills: [],
  maxParallelAgents: DEFAULT_PARALLEL_AGENTS,
  onboarded: false
};

/** The part of the file that says what the agent's models are made from. `ProviderCatalog` changes it. */
export type CatalogState = Pick<
  Stored,
  'ollamaUrl' | 'customProviders' | 'models' | 'activeModel' | 'helperModels' | 'orchestrator' | 'contextLimits' | 'activeVariants'
>;
/** Everything else the user chose. `Preferences` changes it. */
export type PreferenceState = Omit<Stored, keyof CatalogState>;

export function readStored(file: string, read?: TextFiles['read']): Stored {
  return completeStored(readJson<Partial<Stored>>(file, {}, read));
}

/** As `readStored`, or nothing when the file is missing or cannot be read whole, for a reader that already holds something better. */
export function readStoredIfWhole(file: string, read?: TextFiles['read']): Stored | undefined {
  const raw = readJson<unknown>(file, undefined, read);

  return isRecord(raw) ? completeStored(raw as Partial<Stored>) : undefined;
}

export function completeStored(raw: Partial<Stored>): Stored {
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
