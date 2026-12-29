import type { AgentEvent, RunOptions, AskAnswer, ToolCall } from '@mempengy/shared/events';
import type { BaseChatModelCallOptions } from '@langchain/core/language_models/chat_models';
import type { StoredMessage, AIMessageChunkFields } from '@langchain/core/messages';
import type { MemorySaver } from '@langchain/langgraph';
import type { AgentDecision } from '../../agent/service';
import type { AgentDeps } from '../../agent/agent-deps';
import type { Workspace } from '../types';

export type TurnInput =
  | { kind: 'send'; content: string | unknown[] }
  | { kind: 'answer'; answers: AskAnswer[] | null }
  | { kind: 'resume'; decisions: AgentDecision[]; approvedCalls?: ToolCall[] }
  | { kind: 'compact' }
  | { kind: 'complete'; prompt: string; timeoutMs: number };

export interface SavedThread {
  storage: MemorySaver['storage'][string];
  writes: MemorySaver['writes'];
  latest: string | null;
}

export interface ExtensionFile {
  path: string;
  mode: number;
  digest: string;
  bytes: Uint8Array;
}

export interface ControlTool {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}

export interface Turn {
  controlTools?: ControlTool[];
  connectors?: Record<string, { command: string; args?: string[] }>;
  externalTools?: string[];
  extensions?: ExtensionFile[];
  spill?: ExtensionFile[];
  skillSources?: string[];
  options: Omit<RunOptions, 'steer'>;
  input: TurnInput;
  saved: SavedThread;
  instructions: string;
  profile?: ReturnType<NonNullable<NonNullable<AgentDeps['personal']>['profile']>>;
  aboutUser?: string;
  helperModels: ReturnType<NonNullable<AgentDeps['helperModels']>>;
  orchestrator: ReturnType<NonNullable<AgentDeps['orchestrator']>>;
  models: Record<string, { limit: number; vision: boolean; toolImages: boolean }>;
  allowedCommands: string[];
  isPlanning: boolean;
  hasNetwork: boolean;
  unsavedBranch?: string;
  publishesOutputs?: boolean;
}

export type TurnRequest =
  | { kind: 'tool'; name: string; args: Record<string, unknown>; callId: string }
  | { kind: 'plan'; isPlanning: boolean }
  | { kind: 'event'; event: AgentEvent }
  | { kind: 'steer'; task?: string }
  | { kind: 'steered'; index: number }
  | { kind: 'unsaved-work' }
  | { kind: 'publish-outputs' }
  | { kind: 'fresh-computer' }
  | { kind: 'checkpoint'; saved: SavedThread; spill?: ExtensionFile[] }
  | { kind: 'model'; model: string; variant?: string; messages: StoredMessage[]; tools: unknown[]; toolChoice?: BaseChatModelCallOptions['tool_choice'] };

export interface TurnChannel {
  request(request: TurnRequest, onChunk?: (chunk: AIMessageChunkFields) => void): Promise<unknown>;
  signal: AbortSignal;
}

export type TurnRunner = (turn: Turn, workspace: Workspace, channel: TurnChannel) => Promise<string | null>;
export type TurnHandler = (request: TurnRequest, chunk: (value: AIMessageChunkFields) => void) => Promise<unknown>;
