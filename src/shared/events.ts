import type { Shown } from './shown'
import type { Actor } from './actor'
import type { HuddleInfo } from './ipc'
// One event union shared by main and renderer. The UI only ever sees these.
export type ToolCall = { id: string; name: string; args: Record<string, unknown> }

export type AgentEvent =
  | { type: 'run_start'; threadId: string }
  | { type: 'model_change'; from: string; to: string }
  // `ns` is non-empty for a sub-agent's events; `task` is then the id of the `task` tool call that delegated the work.
  | { type: 'token'; ns: string[]; task?: string; text: string }
  | { type: 'tool_start'; ns: string[]; task?: string; call: ToolCall }
  | { type: 'tool_end'; ns: string[]; task?: string; id: string; name: string; output: string; error?: boolean; image?: string }
  | { type: 'artifact_draft'; artifactId?: number; heading: string; markdown: string } // a section being written, before the tool call completes; not persisted
  | { type: 'tool_draft'; name: string; chars: number; artifactId?: number } // a tool call the model is still writing: its name and how much of it so far (not persisted)
  | { type: 'artifact_changed'; artifactId: number; version: number; actor: Actor } // a document or file changed; the window refreshes (not persisted)
  | { type: 'huddle_state'; huddle: HuddleInfo | null } // the huddle in this chat, as it is now (not persisted)
  | { type: 'huddle_post'; from: Actor; name: string; text: string; mentions: string[] } // a message on the huddle floor or in a member thread (saved, so it stays in the transcript)
  // A member's message while it is still being written. The member's run emits it without `from`; the huddle service adds who, and shows it in the chat the huddle works in. `done` clears it. Not persisted.
  | { type: 'huddle_draft'; from?: Actor; name?: string; text: string; to?: string; done?: boolean }
  | { type: 'huddle_marker'; at: 'start' | 'end'; huddleId: string; /** What the huddle is for (on start). */ goal?: string; /** A short title for it (on start), when the persona proposed one. */ title?: string; /** When it happened, for how long it ran. */ ts?: number } // a huddle began or ended in this chat (saved)
  | { type: 'usage'; input: number; limit: number } // tokens sent on the latest model call, and the model's window
  | { type: 'title'; title: string } // the thread got a written title (not saved)
  | { type: 'thought'; ns: string[]; task?: string; text: string } // the model's reasoning, as it streams
  | { type: 'summary_token'; text: string } // the summary of older messages, as it is written (not saved)
  | { type: 'compacting' } // a summary is being written (not saved)
  | { type: 'compacted'; summary?: string; checkpointId?: string | null } // older messages were summarized to make room (manual compacts record the pre-compaction checkpoint)
  | { type: 'todos'; ns?: string[]; task?: string; todos: { content: string; status: 'pending' | 'in_progress' | 'completed' }[] }
  | { type: 'a2ui'; ns?: string[]; task?: string; surface: string } // a validated visual surface shown in chat
  | { type: 'show'; ns?: string[]; task?: string; show: Shown } // a picture or pre-built page shown in chat
  | { type: 'ask'; callId: string; questions: AskQuestion[] } // the agent is waiting for the user's choices
  | { type: 'answered'; callId: string; answers: AskAnswer[] | null } // null: the user skipped
  | { type: 'interrupt'; requests: { call: ToolCall; allowed: string[]; description?: string }[] }
  | { type: 'decision'; decisions: Decision[] }
  | { type: 'run_end'; threadId: string; reason: 'done' | 'interrupted' | 'stopped' }
  | { type: 'turn_changes'; changes: TurnChanges } // the files this turn changed in the workspace
  | { type: 'error'; message: string }

/** One file a turn changed. Line counts are null for a binary file. */
export interface ChangedFile { path: string; status: 'A' | 'M' | 'D'; additions: number | null; deletions: number | null }
/** What a turn did to the workspace. `start` and `end` name the snapshots the diff of a file is read from. */
export interface TurnChanges { /** A file of an added folder has an absolute path and its own snapshots. */ files: (ChangedFile & { start?: string; end?: string })[]; additions: number; deletions: number; truncated: boolean; start: string; end: string }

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
  /**
   * `alwaysAllow`: also remember this command prefix (or `run_checks`) for the chat's project, so it stops asking.
   * `scope: 'chat'`: also keep network access on for the rest of this chat (shell commands only).
   */
  | { type: 'approve'; alwaysAllow?: string; scope?: 'chat' }
  | { type: 'reject'; message?: string }
  /** `scope: 'chat'` also keeps network access on for the rest of this chat (shell commands only). */
  | { type: 'edit'; args: Record<string, unknown>; scope?: 'chat' }

/** What each mode asks about is defined in policy.ts. ask: changes, commands, page actions and connectors wait. edits: workspace edits and sandboxed commands go through. auto: nothing asks. */
export type PermissionMode = 'ask' | 'edits' | 'auto'
export const PERMISSION_MODES: { id: PermissionMode; label: string; hint: (name: string) => string }[] = [
  { id: 'ask', label: 'Ask first', hint: (name) => `${name} checks with you before it changes files, runs commands, acts on web pages or uses connectors.` },
  { id: 'edits', label: 'Auto-approve edits', hint: (name) => `${name} edits workspace files and runs sandboxed commands on its own. Network access, git changes and connectors still need your OK.` },
  { id: 'auto', label: 'Auto-approve everything', hint: (name) => `${name} won’t ask first. Commands run with your full permissions.` }
]

/** What a chat is for: `work` (documents, artifacts, research) or `code` (a coding agent in a folder). Fixed when the chat is created. */
export type ThreadMode = 'work' | 'code'

export const THREAD_MODES: { id: ThreadMode; label: string; hint: string }[] = [
  { id: 'work', label: 'Work', hint: 'Documents, research and files. Writes reports, slides and spreadsheets.' },
  { id: 'code', label: 'Code', hint: 'A coding agent in your project folder. Reads, edits and tests code.' }
]

export interface SandboxConfig {
  /** When true, commands run inside the OS sandbox. Fails closed if unavailable. */
  enabled: boolean
  /** When true, sandboxed commands may access the network. Off by default. */
  network: boolean
  /** With `network` off: commands can still reach package registries (npm, PyPI, Maven and others) through a filtering proxy. */
  registries?: boolean
}

/** A waiting message handed to a run that is under way. `record` puts it in the transcript, at its place in the run's stream. */
export interface Steer {
  content: string | unknown[]
  record: () => void
}

export interface RunOptions {
  threadId: string
  workspace: string
  /** The project's added folders that exist now, as absolute paths. */
  folders?: string[]
  /** The added folders may be read but not changed (a background worker). */
  readOnlyFolders?: boolean
  /** Added folders that could not be found, so the agent can say so. */
  missingFolders?: string[]
  /** Instructions of the chat's project, added to the system prompt. */
  instructions?: string
  model: string // "provider:model", resolved with initChatModel
  permission?: PermissionMode // defaults to ask
  mode?: ThreadMode // defaults to work
  sandbox?: SandboxConfig
  /** A huddle member's hat: its expertise and rules are added to the prompt, and only the member tools are offered. */
  hat?: { id: string; name: string; prompt: string }
  /** A member without the blind round: it reads the others' posts before its first take (the eval's blindRound: false). */
  openRules?: boolean
  /** Messages the user sent since the run began, asked for after each round of tool calls. */
  steer?: () => Promise<Steer[]>
}
