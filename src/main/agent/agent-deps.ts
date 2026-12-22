import type { ComputerAccess } from '../computer/access';
import type { NetworkApprovals } from './network-approvals';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { RunOptions } from '../../shared/events';
import type { HelperModels, Profile } from '../../shared/ipc';
import { type AgentBlueprint } from './agent-factory';
import { type ThreadCheckpointer } from './checkpointer';
import { type ModelProfile } from './profiles';

/** What an AgentService is made of. Everything is optional, so a test can make one from a model alone. */
export interface AgentDeps {
  /** The model for an id like "provider:model", at the variant chosen for it unless one is given ("" is the provider's default). Called when an agent is first built. */
  resolveModel?: (id: string, variant?: string) => Promise<BaseLanguageModel> | BaseLanguageModel;
  /** The tools the app provides. */
  tools?: () => StructuredToolInterface[];
  /** Tools from connected MCP servers. */
  externalTools?: () => Promise<StructuredToolInterface[]>;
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
  /** The user's own additions: standing instructions, memory, and where the enabled skills are. */
  personal?: {
    instructions: () => string;
    profile?: () => Profile;
    memory?: () => string;
    skillSources: (workspace: string) => string[];
    userSkillsDir: string;
    pluginsDir?: string;
  };
  /** Sandbox access for checking edited files in code chats. */
  diagnostics?: AgentBlueprint['diagnostics'];
  /** Whether a chat is in plan mode. */
  isPlanning?: (threadId: string) => boolean;
  /** Command prefixes always allowed in the project of a chat. */
  allowedCommands?: (threadId: string | undefined) => string[];
  /** Where the user's OKs for network access are kept. The shell tools must be given the same one. */
  networkApprovals?: NetworkApprovals;
  /** Which chats may use the computer. Without it, no card is shown. */
  computerAccess?: ComputerAccess;
  /** Whether "provider:model" can be shown pictures. */
  seesImages?: (model: string) => boolean;
  /** Whether the provider accepts images directly inside tool result messages. */
  takesImagesInToolResults?: (model: string) => boolean;
  /** The chosen variant (reasoning effort etc.) per "provider:model"; part of what a model behaves like. */
  variantOf?: (model: string) => string;
  /** The models chosen for helper work; empty means the chat's own model. */
  helperModels?: () => Partial<HelperModels>;
  /** Tokens one run in a code chat may use before it asks whether to go on. */
  runBudget?: number;
  /** Whether a chat's next model call is refused (a huddle that used its budget). */
  callRefused?: (threadId: string) => boolean;
  /** Told of every model call in a run, helpers and summaries included. The eval runner meters with it. */
  callbacks?: BaseCallbackHandler[];
}

export const HELPER_ROLES = ['explore', 'research', 'quick'] as const;

/** What one build of the agent is made from, beside the run's own options. */
export type AgentParts = Pick<AgentBlueprint, 'permission' | 'sandbox' | 'compactNow' | 'tools' | 'externalTools' | 'instructions' | 'skillSources'> & {
  limit: number;
  mode: NonNullable<AgentBlueprint['mode']>;
  chosen: Partial<HelperModels>;
  helpers: NonNullable<AgentBlueprint['helpers']>;
};

/** A huddle member's part of the key: its hat, and which rules it runs under. */
export const hatKey = (options: RunOptions) =>
  options.hat ? `${options.hat.id}:${options.hat.prompt}${options.openRules ? ':open' : ''}${options.readOnly ? ':ro' : ''}` : '';

/** What the service hands on to each agent as it was given. */
export type PassedThroughDeps = Pick<
  AgentDeps,
  'spillDir' | 'personal' | 'allowedCommands' | 'networkApprovals' | 'computerAccess' | 'isPlanning' | 'diagnostics' | 'runBudget' | 'callRefused' | 'callbacks'
>;
