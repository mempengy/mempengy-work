// One event union shared by main and renderer. The UI only ever sees these.
export type ToolCall = { id: string; name: string; args: Record<string, unknown> }

export type AgentEvent =
  | { type: 'run_start'; threadId: string }
  | { type: 'model_change'; from: string; to: string }
  // `ns` is non-empty for a sub-agent's events; `task` is then the id of the `task` tool call that delegated the work.
  | { type: 'token'; ns: string[]; task?: string; text: string }
  | { type: 'tool_start'; ns: string[]; task?: string; call: ToolCall }
  | { type: 'tool_end'; ns: string[]; task?: string; id: string; name: string; output: string; error?: boolean }
  | { type: 'artifact_draft'; artifactId?: number; heading: string; markdown: string } // a section being written, before the tool call completes; not persisted
  | { type: 'usage'; input: number; limit: number } // tokens sent on the latest model call, and the model's window
  | { type: 'title'; title: string } // the thread got a written title (not saved)
  | { type: 'thought'; ns: string[]; task?: string; text: string } // the model's reasoning, as it streams
  | { type: 'summary_token'; text: string } // the summary of older messages, as it is written (not saved)
  | { type: 'compacting' } // a summary is being written (not saved)
  | { type: 'compacted'; summary?: string } // older messages were summarized to make room
  | { type: 'todos'; ns?: string[]; task?: string; todos: { content: string; status: 'pending' | 'in_progress' | 'completed' }[] }
  | { type: 'a2ui'; ns?: string[]; task?: string; surface: string } // a validated visual surface shown in chat
  | { type: 'ask'; callId: string; questions: AskQuestion[] } // the agent is waiting for the user's choices
  | { type: 'answered'; callId: string; answers: AskAnswer[] | null } // null: the user skipped
  | { type: 'interrupt'; requests: { call: ToolCall; allowed: string[]; description?: string }[] }
  | { type: 'decision'; decisions: Decision[] }
  | { type: 'run_end'; threadId: string; reason: 'done' | 'interrupted' | 'stopped' }
  | { type: 'error'; message: string }

export interface AskQuestion {
  question: string
  header: string
  /** Two to four choices, or none for an open question answered by typing. */
  options: { label: string; description?: string }[]
  multiSelect: boolean
  placeholder?: string
}
export interface AskAnswer {
  question: string
  selected: string[]
  /** The user's own words, when none of the options fit or they wanted to add to one. */
  text?: string
}

export type Decision =
  | { type: 'approve' }
  | { type: 'reject'; message?: string }
  | { type: 'edit'; args: Record<string, unknown> }

/** ask: every command and file change waits for approval. edits: file changes in the workspace go through, commands still ask. auto: nothing asks. */
export type PermissionMode = 'ask' | 'edits' | 'auto'
export const PERMISSION_MODES: { id: PermissionMode; label: string; hint: string }[] = [
  { id: 'ask', label: 'Ask before running', hint: 'Every command and file change waits for your approval.' },
  { id: 'edits', label: 'Auto-approve edits', hint: 'Files in the workspace change freely. Commands still ask.' },
  { id: 'auto', label: 'Auto-approve everything', hint: 'Nothing waits for you. Commands run with your permissions.' }
]

export interface SandboxConfig {
  /** When true, commands run inside the OS sandbox. Fails closed if unavailable. */
  enabled: boolean
  /** When true, sandboxed commands may access the network. Off by default. */
  network: boolean
}

export interface RunOptions {
  threadId: string
  workspace: string
  /** Instructions of the chat's project, added to the system prompt. */
  instructions?: string
  model: string // "provider:model", resolved with initChatModel
  permission?: PermissionMode // defaults to ask
  sandbox?: SandboxConfig
}

/** Wire format for live events: every event is addressed to a thread. */
export interface ThreadEvent {
  threadId: string
  event: AgentEvent
}
