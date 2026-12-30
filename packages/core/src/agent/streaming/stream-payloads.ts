import type { AgentEvent, ChecksResult, RunRole } from '@mempengy/shared/events';
import { messageKind } from '../messages';
import type { VerificationObservation } from '../verification/verification';

/** The parts of LangGraph's stream payloads that are read here. */

export interface TaskPayload {
  id?: string;
  name?: string;
  input?: { lg_tool_call?: { id?: string } };
}

export type MessagePayload = [{ content?: unknown; tool_call_chunks?: unknown }, { tags?: unknown } | undefined];

/** A finished message in the agent's state: the model's own, or a tool's reply. */
export interface StateMessage {
  content?: unknown;
  name?: string;
  status?: string;
  tool_call_id: string;
  tool_calls?: { id: string; name: string; args: Record<string, unknown> }[];
  usage_metadata?: { input_tokens?: unknown };
  artifact?: { thumbnail?: unknown; files?: unknown; chatView?: { feature: string; payload: string } };
  additional_kwargs?: Record<string, unknown>;
}

export interface NodeUpdate {
  todos?: Extract<AgentEvent, { type: 'todos' }>['todos'];
  _summarizationEvent?: CompactionEvent;
  messages?: StateMessage[];
}

export interface CompactionEvent {
  cutoffIndex?: number;
  summaryMessage?: unknown;
}

export interface ActionRequest {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
  arguments?: Record<string, unknown>;
  description?: unknown;
}

export type ReviewConfig = { allowedDecisions?: string[]; allowed_decisions?: string[] };

export interface InterruptValue {
  kind?: string;
  callId: string;
  questions: Extract<AgentEvent, { type: 'ask' }>['questions'];
  actionRequests?: ActionRequest[];
  action_requests?: ActionRequest[];
  reviewConfigs?: ReviewConfig[];
  review_configs?: ReviewConfig[];
}

export type CustomPayload = {
  steered?: () => void;
  subModel?: { task: string; model: string };
  subChecks?: { task: string; checks: ChecksResult };
  compacted?: { summary?: string };
  workspaceStatus?: { phase: 'starting' | 'ready' | 'failed'; detail?: string; at: number };
};

export type PendingCall = {
  index: number;
  name: string;
  args: string;
  at: number;
  /** Characters of arguments written so far. */ chars: number;
  /** The first of them, enough to read an id from. */ head: string;
  sentAt: number;
};

/** How often a growing section is reported while its tool call is still being written. */
export const DRAFT_EVERY_MS = 120;
/** How often the size of any tool call being written is reported. */
export const TOOL_DRAFT_EVERY_MS = 500;
export const HEAD_CHARS = 400;

/**
 * What the stream of one chat remembers from run to run. A resumed run replays calls it already announced, and a sub-agent's
 * events only name their delegation through the "tasks" stream that came earlier.
 */
export class ThreadStream {
  /** Tool calls already announced, so a resume does not announce them again. */
  readonly seenCalls = new Set<string>();
  /**
   * Tool calls whose result was already reported. A step before the model that changes the state (reading the skills, on every turn)
   * makes the framework send the chat's whole history again as an update.
   */
  readonly finishedCalls = new Set<string>();
  /** Sub-agent task id → the `task` tool call that started it. */
  readonly delegations = new Map<string, string>();
  /** `task` tool call → the "provider:model" its sub-agent runs on. */
  readonly subModels = new Map<string, string>();
  /** The last compaction reported, so one summary is shown once. */
  lastCut?: number;

  /** `history` is the chat as saved: the calls in it were reported before, perhaps by an earlier session of the app. */
  constructor(history: readonly unknown[] = []) {
    for (const message of history as StateMessage[]) {
      const kind = messageKind(message);
      if (kind === 'tool') {
        this.finishedCalls.add(message.tool_call_id);
      } else if (kind === 'ai') {
        message.tool_calls?.forEach((call) => this.seenCalls.add(call.id));
      }
    }
  }
}

export interface NormalizerOptions {
  /** The model's context window, reported with each usage figure. */
  limit: number;
  /** The window of a sub-agent's model. Without it, a sub-agent's usage is not reported. */
  limitOf?: (model: string) => number;
  thread: ThreadStream;
  /** The tools whose text is reported while it is written. */
  streamedText?: RunRole['streamedText'];
  emit: (e: AgentEvent) => void;
  /** A summary of older messages was just reported. */
  onCompacted?: (summary?: string) => void;
  onToolOutcome?: (observation: VerificationObservation) => void;
}
