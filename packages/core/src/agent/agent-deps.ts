import type { FolderSnapshots } from './delegation-gate';
import { openAppDatabase, type AppDb } from '../domains';
import { storageRegistry } from '../storage';
import type { NetworkApprovals } from './network-approvals';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { RunLeases } from '../run-leases';
import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { VerificationObservation } from './verification';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { RunOptions } from '@mempengy/shared/events';
import type { HelperModels, Orchestrator, Profile } from '@mempengy/shared/ipc';
import { type AgentBlueprint } from './agent-factory';
import type { AgentExtension } from './extension';
import type { UnsavedWorkChecker } from '../unsaved-work';
import type { OutputsPublisher } from '../outputs-sync';
import type { Workspace } from '../workspace';
import { type ThreadCheckpointer } from './checkpointer';
import { type ModelProfile } from './profiles';

/** What an AgentService is made of. Everything is optional, so a test can make one from a model alone. */
export interface AgentDeps {
  hasContainerAccess?: boolean;
  /** The model for an id like "provider:model", at the variant chosen for it unless one is given ("" is the provider's default). Called when an agent is first built. */
  resolveModel?: (id: string, variant?: string) => Promise<BaseLanguageModel> | BaseLanguageModel;
  /** The tools the app provides. */
  tools?: () => StructuredToolInterface[];
  /** Tools from connected MCP servers. */
  externalTools?: () => Promise<StructuredToolInterface[]>;
  /** Keeps those tools usable while a run has them; the result lets go. */
  holdExternalTools?: () => () => void;
  /** Where each chat's saved graph state lives. In memory when not given. */
  checkpointer?: ThreadCheckpointer;
  /** Where summarized history and oversized tool results are kept: app data, never the user's workspace. */
  spillDir?: string;
  /** How the harness is tuned for a model; by default the profile that applies to it. The eval runner sets it, to compare profiles. */
  profileFor?: (model: string, contextWindow: number) => ModelProfile;
  /** Context window overrides by "provider:model". */
  contextOverrides?: () => Record<string, number>;
  /** Resolves a model's context window in tokens (provider metadata + user overrides). */
  contextLimit?: (model: string) => number;
  /** The user's own additions: standing instructions, what features know about them, and where the enabled skills are. */
  personal?: {
    instructions: () => string;
    profile?: () => Profile;
    /** What features know about the user (personal notes), for the prompt. */
    aboutUser?: () => string;
    skillSources: (workspace: string) => string[] | Promise<string[]>;
    userSkillsDir: string;
    pluginsDir?: string;
    builtinSkillsDir?: string;
  };
  /** Where the file tools read and write. The files of this machine when not given. */
  files?: Workspace['files'];
  /** What the folders say about themselves (their map, their instructions). Read from this machine's folders when not given. */
  context?: Workspace['context'];
  /** Sandbox access for checking edited files in code chats. */
  diagnostics?: AgentBlueprint['diagnostics'];
  /** Whether a chat is in plan mode. */
  isPlanning?: (threadId: string) => boolean;
  /** Asks the computer of a chat that is temporary what it holds that is not saved. Undefined for a chat whose computer keeps its files. */
  unsavedWork?: (threadId: string) => UnsavedWorkChecker | undefined;
  /** Stores the files a chat leaves in its outputs folder. Undefined for a chat whose computer keeps its files. */
  outputs?: (threadId: string) => OutputsPublisher | undefined;
  /** Tells which files a delegated edit changed; without it, or where a folder has no snapshots, its checks run anyway. */
  snapshots?: FolderSnapshots;
  /** Command prefixes always allowed in the project of a chat. */
  allowedCommands?: (threadId: string | undefined) => string[];
  /** Where the user's OKs for network access are kept. The shell tools must be given the same one. */
  networkApprovals?: NetworkApprovals;
  /** Whether "provider:model" can be shown pictures. */
  seesImages?: (model: string) => boolean;
  /** Whether the provider accepts images directly inside tool result messages. */
  takesImagesInToolResults?: (model: string) => boolean;
  /** The chosen variant (reasoning effort etc.) per "provider:model"; part of what a model behaves like. */
  variantOf?: (model: string) => string;
  /** The models chosen for helper work; empty means the chat's own model. */
  helperModels?: () => Partial<HelperModels>;
  /** Orchestrator's role models, read for a run that is orchestrated. */
  orchestrator?: () => Orchestrator;
  /** Tokens one run in a code chat may use before it asks whether to go on. */
  runBudget?: number;
  /** What a feature adds to every agent. */
  extension?: AgentExtension;
  /** Told of every model call in a run, helpers and summaries included. The eval runner meters with it. */
  callbacks?: BaseCallbackHandler[];
  /** Who may run a chat. A run takes the chat's lease first, and stops if it loses it. Without it nothing is held (one process, no database). */
  leases?: RunLeases;
  /** Optional observer for bounded tool outcome metadata, used by offline evaluations. */
  onToolOutcome?: (observation: VerificationObservation) => void;
}

export const HELPER_ROLES = ['explore', 'research', 'quick'] as const;

/** What one build of the agent is made from, beside the run's own options. */
export type AgentParts = Pick<AgentBlueprint, 'permission' | 'sandbox' | 'compactNow' | 'tools' | 'externalTools' | 'instructions' | 'skillSources'> & {
  limit: number;
  mode: NonNullable<AgentBlueprint['mode']>;
  chosen: Partial<HelperModels> & { build?: string };
  helpers: NonNullable<AgentBlueprint['helpers']>;
  hasBuilder: boolean;
  /** Set when Orchestrator's Build model could not be created. */
  buildFallback?: { model: string; fallback: string };
};

/** What an AgentService works with: the deps it was given, with a stand-in for each one it cannot do without. */
export type ServiceDeps = Required<
  Pick<
    AgentDeps,
    | 'resolveModel'
    | 'tools'
    | 'externalTools'
    | 'contextOverrides'
    | 'contextLimit'
    | 'variantOf'
    | 'helperModels'
    | 'orchestrator'
    | 'seesImages'
    | 'takesImagesInToolResults'
    | 'profileFor'
  >
> &
  PassedThroughDeps;

/** A role's part of the key: everything of it an agent is built from. */
export const roleKey = ({ role }: RunOptions) => (role ? JSON.stringify([role.id, role.prompt, role.tools]) : '');

/** What the service hands on to each agent as it was given. */
export type PassedThroughDeps = Pick<
  AgentDeps,
  | 'hasContainerAccess'
  | 'spillDir'
  | 'files'
  | 'context'
  | 'holdExternalTools'
  | 'personal'
  | 'allowedCommands'
  | 'networkApprovals'
  | 'isPlanning'
  | 'unsavedWork'
  | 'outputs'
  | 'snapshots'
  | 'diagnostics'
  | 'runBudget'
  | 'extension'
  | 'callbacks'
  | 'onToolOutcome'
>;

/** A throwaway database with the app's tables, for runs that keep no history. */
export async function memoryDatabase(): Promise<AppDb> {
  return openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
}
