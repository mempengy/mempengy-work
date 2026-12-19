// One event union shared by main and renderer. The UI only ever sees these.
export type ToolCall = { id: string; name: string; args: Record<string, unknown> }

export type AgentEvent =
  | { type: 'run_start'; threadId: string }
  | { type: 'token'; ns: string[]; text: string }
  | { type: 'tool_start'; ns: string[]; call: ToolCall }
  | { type: 'tool_end'; ns: string[]; id: string; name: string; output: string; error?: boolean }
  | { type: 'artifact_draft'; artifactId?: number; heading: string; markdown: string } // a section being written, before the tool call completes; not persisted
  | { type: 'usage'; input: number; limit: number } // tokens sent on the latest model call, and the model's window
  | { type: 'compacting' } // a summary is being written (not saved)
  | { type: 'compacted'; before?: number } // older messages were summarized to make room
  | { type: 'todos'; todos: { content: string; status: 'pending' | 'in_progress' | 'completed' }[] }
  | { type: 'interrupt'; requests: { call: ToolCall; allowed: string[]; description?: string }[] }
  | { type: 'decision'; decisions: Decision[] }
  | { type: 'run_end'; threadId: string; reason: 'done' | 'interrupted' | 'stopped' }
  | { type: 'error'; message: string }

export type Decision =
  | { type: 'approve' }
  | { type: 'reject'; message?: string }
  | { type: 'edit'; args: Record<string, unknown> }

export interface RunOptions {
  threadId: string
  workspace: string
  model: string // "provider:model", resolved with initChatModel
}

/** Wire format for live events: every event is addressed to a thread. */
export interface ThreadEvent {
  threadId: string
  event: AgentEvent
}
