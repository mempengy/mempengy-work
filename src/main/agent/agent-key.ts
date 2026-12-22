import { createHash } from 'node:crypto';
import type { SandboxConfig, PermissionMode, ThreadMode } from '../../shared/events';

/**
 * Everything an agent is built from. Two runs with the same inputs share one agent; change any input and the next run builds
 * a new one. What is not here (API keys, provider addresses, connected servers, skill files) is handled by the stores that own
 * it, which announce a change when it happens.
 */
export interface AgentInputs {
  workspace: string;
  folders?: string[];
  readOnlyFolders?: boolean;
  model: string;
  /** The models chosen for helpers (explore, research, quick), "" for the chat's own. */
  helpers: string[];
  variant: string;
  vision?: boolean;
  contextLimit: number;
  permission: PermissionMode;
  /** Work and code chats get different tools and prompts, so they never share an agent. */
  mode: ThreadMode;
  sandbox: SandboxConfig;
  /** The app's own tools by name: a feature switched on or off in Settings changes them. */
  tools: string[];
  externalTools: string[];
  /** A compaction the user asked for runs on an agent of its own, so it never touches a run that shares the others. */
  compactNow?: boolean;
  /** Standing instructions, the project's instructions and memory, as they will appear in the prompt. */
  instructions: string;
  skillSources: string[];
  /** A huddle member's hat (its id and prompt), or '' for a chat that is not a member. */
  hat?: string;
}

export function agentKey(i: AgentInputs): string {
  const stable = [
    i.workspace,
    i.model,
    i.helpers,
    i.variant,
    !!i.vision,
    i.contextLimit,
    i.permission,
    i.mode,
    !!i.sandbox.enabled,
    !!i.sandbox.network,
    !!i.sandbox.registries,
    i.tools,
    i.externalTools,
    !!i.compactNow,
    i.instructions,
    i.skillSources,
    i.folders ?? [],
    !!i.readOnlyFolders,
    i.hat ?? ''
  ];

  return createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}
