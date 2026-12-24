import type { ComputerMode } from '../computer';
import { copy, theme } from '../../themes/active';
import type { PermissionMode, SandboxConfig } from '../events';
import type { ModelModalities, ProviderAuthStatus, ProviderMeta } from '../provider';

export type ProviderId = string;

/** A user-added OpenAI-compatible provider. Its id is "custom-<uid>" (no colon, so "provider:model" keeps splitting); models come from GET {baseUrl}/models. */
export interface CustomProvider {
  id: string;
  name: string;
  baseUrl: string;
}

export type SearchProviderId = 'duckduckgo' | 'brave' | 'tavily' | 'exa' | 'searxng';

export const SEARCH_PROVIDERS: { id: SearchProviderId; label: string; needsKey: boolean; needsUrl?: boolean; hint: string; docs: string }[] = [
  { id: 'duckduckgo', label: copy.common.search.duckduckgo.label, needsKey: false, hint: '', docs: copy.common.search.duckduckgo.docs },
  { id: 'brave', label: copy.common.search.brave.label, needsKey: true, hint: 'BSA…', docs: copy.common.search.brave.docs },
  { id: 'tavily', label: copy.common.search.tavily.label, needsKey: true, hint: 'tvly-…', docs: copy.common.search.tavily.docs },
  { id: 'exa', label: copy.common.search.exa.label, needsKey: true, hint: copy.common.search.exa.hint, docs: copy.common.search.exa.docs },
  {
    id: 'searxng',
    label: copy.common.search.searxng.label,
    needsKey: false,
    needsUrl: true,
    hint: 'https://searx.example.com',
    docs: copy.common.search.searxng.docs
  }
];

export interface SearchSettings {
  provider: SearchProviderId;
  searxngUrl: string;
  keys: Record<SearchProviderId, boolean>;
}

export interface ModelEntry {
  provider: ProviderId; // built-in id or "custom-<uid>" for user-added providers
  id: string;
  /** Display name, when the provider reports one. */
  name?: string;
  /** Selectable variants (reasoning effort etc.), provider-defined; absent when the provider reports none. */
  variants?: string[];
  /** Supported input/output modalities when the provider reports them. */
  modalities?: ModelModalities;
  /** Whether the model takes pictures, when the provider says; absent means unknown. */
  vision?: boolean;
  /** Context window in tokens when reported by the provider. */
  contextWindow?: number;
}

/** Canonical order for effort-style variants; variants outside it sort last, alphabetically. */
export const EFFORT_ORDER = ['minimal', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];

export const effortRank = (effort: string) => {
  const i = EFFORT_ORDER.indexOf(effort);

  return i === -1 ? EFFORT_ORDER.length : i;
};

/** The kinds of helper work that can run on a model of their own: reading code and reviewing changes, reading the web, and quick jobs (titles, summaries). */
export const HELPER_ROLES = ['explore', 'research', 'quick'] as const;

export type HelperRole = (typeof HELPER_ROLES)[number];

export type HelperModels = Record<HelperRole, string>;

/** The roles Orchestrator gives a model to: the one that leads, the one that edits and the one that reads code. */
export const ORCHESTRATOR_ROLES = ['design', 'build', 'explore'] as const;

export type OrchestratorRole = (typeof ORCHESTRATOR_ROLES)[number];

/** A model for each role in Code chats; '' for Build or Explore means the Design model. The choices are kept while it is off. */
export type Orchestrator = { isOn: boolean } & Record<OrchestratorRole, string>;

export const ORCHESTRATOR_OFF: Orchestrator = { isOn: false, design: '', build: '', explore: '' };

/** The model a chat of this kind runs on, unless a feature chose one for it. */
export function chatModelOf({ activeModel, orchestrator }: { activeModel: string; orchestrator?: Orchestrator }, mode: string | undefined): string {
  return mode === 'code' && orchestrator?.isOn && orchestrator.design ? orchestrator.design : activeModel;
}

export type ComputerPermission = 'accessibility' | 'screen';

/** Whether this computer can be controlled, and which of the macOS permissions Mempengy has. */
export type ComputerStatus = { supported: boolean } & Record<ComputerPermission, boolean>;

/** Token counts, summed. `input` excludes what was read from the cache, which is `cached`. */
export interface TokenTotals {
  input: number;
  cached: number;
  output: number;
  /** Model calls, and how many of them came back without token counts. */
  calls: number;
  unreported: number;
}

/** Token usage over the last days, by the computer's local date. */
export interface UsageReport {
  /** Oldest first, one for every day in the range, including days with nothing. `day` is YYYY-MM-DD. */
  days: (TokenTotals & { day: string })[];
  /** Most tokens first. */
  models: (TokenTotals & { provider: string; model: string })[];
}

/** Everything the UI may know about settings. API keys are never included. */
export interface PublicSettings {
  /** Metadata for all built-in providers, supplied by their ModelProvider implementations. */
  providers: ProviderMeta[];
  /** Built-ins always present; custom providers as added. True when an API key or OAuth credential is stored. */
  keys: Record<string, boolean>;
  /** Secret-free connection metadata per provider (method used, optional account label, reauth flag). */
  authStatus: Record<string, ProviderAuthStatus>;
  ollamaUrl: string;
  customProviders: CustomProvider[];
  models: ModelEntry[];
  activeModel: string; // "provider:model"
  /** The model for each kind of helper work ("provider:model"); empty means the chat's own model. */
  helperModels: HelperModels;
  orchestrator: Orchestrator;
  workspace: string | null;
  recents: string[];
  contextLimits: Record<string, number>;
  /** The chosen variant (reasoning effort etc.) per "provider:model"; "" or absent = provider default. */
  activeVariants: Record<string, string>;
  permissionMode: PermissionMode;
  sandbox: SandboxConfig;
  sandboxAvailable: boolean;
  sandboxLabel: string | null;
  /** Whether chats may see and control other apps (macOS). */
  computerAccess: ComputerMode;
  /** Tokens a new huddle may spend before it pauses and asks. */
  huddleBudget: number;
  /** Agents that may run at the same time; more wait their turn. */
  maxParallelAgents: number;
  /** Whether the facilitator may hatch experts of its own for a chat (huddle_hatch). */
  huddleHatch: boolean;
  /** The most experts the facilitator may hatch in one chat. */
  huddleHatchLimit: number;
  /** Messages in one expert-to-expert thread, counting the question. */
  huddleThreadLimit: number;
  /** How many messages may follow from one another before experts cannot ask or wake each other. */
  huddleDepthLimit: number;
  /** Experimental feature switch: huddles are off until the user turns them on. */
  huddleEnabled: boolean;
  search: SearchSettings;
  /** Standing instructions that apply to every chat. */
  instructions: string;
  /** Who the agent is called, how it talks, and what to call the user. */
  profile: Profile;
  /** False until the first-launch dialog has been finished or dismissed. */
  onboarded: boolean;
  encryptionAvailable: boolean;
}

export interface MemoryNote {
  id: number;
  text: string;
  at: number;
}

/** Instructions everyone on the project gets (its file), or the user's own for it (kept in the app). */
export type InstructionScope = 'shared' | 'personal';

export interface ProjectInstructions {
  path: string;
  exists: boolean;
  content: string;
}

export interface Profile {
  personaName: string;
  tone: string;
  userName: string;
}

export const DEFAULT_PERSONA = theme.brand.persona;

export const PROFILE_LIMITS = { name: 40, tone: 500 } as const;

/** The renderer may change the active model and modes; model lists come from the providers and are never edited here. */
export type SettingsPatch = Partial<
  Pick<
    PublicSettings,
    | 'activeModel'
    | 'permissionMode'
    | 'sandbox'
    | 'computerAccess'
    | 'huddleBudget'
    | 'huddleEnabled'
    | 'maxParallelAgents'
    | 'huddleHatch'
    | 'huddleHatchLimit'
    | 'huddleThreadLimit'
    | 'huddleDepthLimit'
  >
> & { helperModels?: Partial<HelperModels>; orchestrator?: Partial<Orchestrator> };
