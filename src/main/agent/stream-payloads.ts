import type { AgentEvent } from '../../shared/events';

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
  artifact?: { thumbnail?: unknown; files?: unknown; show?: Extract<AgentEvent, { type: 'show' }>['show'] };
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
