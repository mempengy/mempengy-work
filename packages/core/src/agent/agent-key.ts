import { createHash } from 'node:crypto';
import type { SandboxConfig, PermissionMode, ThreadMode } from '@mempengy/shared/events';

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
  /** Effective profiles used by the lead and any distinct helper model. */
  profiles?: string[];
  /** Whether Orchestrator offers a builder, which it can do on the chat's own model. */
  hasBuilder?: boolean;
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
  /** What the chat's role adds and allows, or '' for a chat without one. */
  role?: string;
}

const OMIT_PROFILE_KEYS = new Set(['apiKey', 'credentials', 'secret', 'token', 'timestamp', 'createdAt', 'updatedAt']);

/** Canonicalizes profile data for the agent cache key; arrays keep their declared order and executable values are omitted. */
export function profileFingerprint(value: unknown): string {
  const normalize = (part: unknown): unknown => {
    if (Array.isArray(part)) {
      return part.filter((value) => typeof value !== 'function' && value !== undefined).map(normalize);
    }

    if (part && typeof part === 'object') {
      return Object.fromEntries(
        Object.entries(part)
          .filter(([key, entry]) => !OMIT_PROFILE_KEYS.has(key) && typeof entry !== 'function' && entry !== undefined)
          .sort(([first], [second]) => {
            if (first < second) {
              return -1;
            }

            if (first > second) {
              return 1;
            }

            return 0;
          })
          .map(([key, entry]) => [key, normalize(entry)])
      );
    }

    if (typeof part === 'function' || typeof part === 'undefined') {
      return undefined;
    }

    return part;
  };

  return JSON.stringify(normalize(value));
}

export function agentKey(i: AgentInputs): string {
  const stable = [
    i.workspace,
    i.model,
    i.helpers,
    i.profiles ?? [],
    !!i.hasBuilder,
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
    i.role ?? ''
  ];

  return createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}
