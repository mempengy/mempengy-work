import type { Actor } from './actor';
import { copy } from '@mempengy/themes/active';

// One event union shared by main and renderer. The UI only ever sees these.
export type ToolCall = { id: string; name: string; args: Record<string, unknown> };

/** The checks run after a delegated edit. `summary` says how each went, or why none ran. */
export interface ChecksResult {
  state: 'passed' | 'failed' | 'skipped';
  summary: string;
}

/**
 * What a feature tells a chat. The core knows the envelope and nothing of `body`: a saved one joins the transcript as a block of its
 * own kind that the feature draws, and a moment is shown once and not kept.
 */
export interface FeatureEvent {
  type: 'feature';
  /** The id of the feature that says it. */
  feature: string;
  /** What kind of thing it is, as the feature names it: "post", "marker". */
  name: string;
  body: Record<string, unknown>;
  /** Describes the moment: it is not saved and not a block. */
  isMoment?: true;
  /** From here the chat's own agent speaks as a part of the feature (`enter`), until it leaves. */
  session?: 'enter' | 'leave';
  /** What the block says, in a few words, for the tools that read a chat. */
  say?: string;
}

export type AgentEvent =
  | { type: 'run_start'; threadId: string }
  | { type: 'model_change'; from: string; to: string }
  | { type: 'build_fallback'; model: string; fallback: string } // Orchestrator's Build model could not be created, so the builder runs on `fallback`
  // `ns` is non-empty for a sub-agent's events; `task` is then the id of the `task` tool call that delegated the work.
  | { type: 'token'; ns: string[]; task?: string; text: string }
  | { type: 'tool_start'; ns: string[]; task?: string; call: ToolCall }
  | {
      type: 'tool_end';
      ns: string[];
      task?: string;
      id: string;
      name: string;
      output: string;
      error?: boolean;
      image?: string;
      /** Files the tool saved: relative to the chat's folder, or absolute in an added one. */ files?: string[];
    }
  | { type: 'message_draft'; text: string; to?: string } // a message being written in a tool call of a chat with a role (see `RunRole.streamedText`); not persisted
  | { type: 'artifact_draft'; artifactId?: number; heading: string; markdown: string } // a section being written, before the tool call completes; not persisted
  | { type: 'tool_draft'; index: number; name: string; chars: number; artifactId?: number; subject?: Record<string, string> } // a tool call the model is still writing: its place in the message, its name, how much of it so far, and the short arguments that say what it is about (not persisted)
  | { type: 'artifact_changed'; artifactId: number; version: number; actor: Actor } // a document or file changed; the window refreshes (not persisted)
  | FeatureEvent
  | { type: 'sub_message'; task: string; text: string } // the user's message reached the sub-agent of this `task` call
  | { type: 'sub_model'; task: string; model: string } // the "provider:model" the sub-agent of this `task` call runs on
  | { type: 'sub_checks'; task: string; checks: ChecksResult } // how the project's checks went after the builder of this `task` call
  | { type: 'sub_usage'; task: string; input: number; limit: number } // as `usage`, for the sub-agent of this `task` call
  | { type: 'usage'; input: number; limit: number } // tokens sent on the latest model call, and the model's window
  | { type: 'title'; title: string } // the thread got a written title (not saved)
  | { type: 'thought'; ns: string[]; task?: string; text: string } // the model's reasoning, as it streams
  | { type: 'thought_end'; ns: string[]; task?: string } // the reasoning is over: the model has started to write a tool call
  | { type: 'summary_token'; text: string; ns?: string[]; task?: string } // the summary of older messages, as it is written (not saved)
  | { type: 'model_status'; phase: 'sent' | 'streaming' | 'retry' | 'failed' | 'done'; detail?: string; at: number } // where the current model call is (not saved)
  | { type: 'workspace_status'; phase: 'starting' | 'ready' | 'failed'; detail?: string; at: number } // a computer is being started for the chat's call, and how it ended (not saved)
  | { type: 'compacting' } // a summary is being written (not saved)
  | { type: 'compacted'; summary?: string; checkpointId?: string | null; ns?: string[]; task?: string } // older messages were summarized to make room (manual compacts record the pre-compaction checkpoint)
  | { type: 'todos'; ns?: string[]; task?: string; todos: { content: string; status: 'pending' | 'in_progress' | 'completed' }[] }
  | { type: 'chat_view'; ns?: string[]; task?: string; feature: string; payload: string } // something a feature's tool shows in the chat, which the feature draws
  | { type: 'ask'; callId: string; questions: AskQuestion[] } // the agent is waiting for the user's choices
  | { type: 'answered'; callId: string; answers: AskAnswer[] | null } // null: the user skipped
  | { type: 'interrupt'; requests: { call: ToolCall; allowed: string[]; description?: string }[] }
  | { type: 'decision'; decisions: Decision[] }
  /** `cause: 'lost'` marks a run cut off by the machine under it: the server restarted, another server took the chat, or the computer went away. It can be resumed. */
  | { type: 'run_end'; threadId: string; reason: 'done' | 'interrupted' | 'stopped'; cause?: 'lost' }
  | { type: 'turn_changes'; changes: TurnChanges } // the files this turn changed in the workspace
  | { type: 'wake'; finished: FinishedWork[] } // background work ended while the agent was not looking, and it was told
  | { type: 'notice'; message: string } // something the person is told that is not the agent's doing and does not end the run
  | { type: 'error'; message: string };

/** A background job or worker that ended, and how. */
export interface FinishedWork {
  /** `job`, or the id of the feature that ran it. */
  kind: string;
  /** What the feature says of it in the transcript, when it is not a job: "Worker docs finished". */
  label?: string;
  name: string;
  status: string;
}

/** One file a turn changed. Line counts are null for a binary file. */
export interface ChangedFile {
  path: string;
  status: 'A' | 'M' | 'D';
  additions: number | null;
  deletions: number | null;
}
/** What a turn did to the workspace. `start` and `end` name the snapshots the diff of a file is read from. */
export interface TurnChanges {
  /** A file of an added folder has an absolute path and its own snapshots. */ files: (ChangedFile & { start?: string; end?: string })[];
  additions: number;
  deletions: number;
  truncated: boolean;
  start: string;
  end: string;
}

export interface AskQuestion {
  question: string;
  header: string;
  /** Two to four choices, or none for an open question answered by typing. */
  options: { label: string; description?: string }[];
  multiSelect: boolean;
  placeholder?: string;
  /** Asks to approve the plan written above, so it is drawn in the conversation under it. */
  isPlanApproval?: boolean;
}
export interface AskAnswer {
  question: string;
  selected: string[];
  /** The user's own words, when none of the options fit or they wanted to add to one. */
  text?: string;
}

export type Decision =
  /**
   * `alwaysAllow`: also remember this command prefix (or `run_checks`) for the chat's project, so it stops asking.
   * `scope: 'chat'`: also keep what the call asked for, network access or accepting connections, on for the rest of this chat (shell commands only).
   */
  /** `answer`: what a feature's own card answered beyond yes or no. The feature that asked reads and checks it; the core only carries it. */
  | { type: 'approve'; alwaysAllow?: string; scope?: 'chat'; answer?: { feature: string; value: string } }
  | { type: 'reject'; message?: string }
  /** `scope: 'chat'` as for `approve`. */
  | { type: 'edit'; args: Record<string, unknown>; scope?: 'chat' };

/** What each mode asks about is defined in policy.ts. ask: changes, commands, page actions and connectors wait. edits: workspace edits and sandboxed commands go through. auto: only installing and removing skills, plugins and connectors asks. */
export type PermissionMode = 'ask' | 'edits' | 'auto';
/** What a chat starts with when neither the chat nor the user has chosen: auto-approve edits. */
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'edits';
export const PERMISSION_MODES: { id: PermissionMode; label: string; hint: (name: string) => string }[] = [
  { id: 'ask', label: copy.common.permissions.ask.label, hint: (name) => copy.common.permissions.ask.hint(name) },
  { id: 'edits', label: copy.common.permissions.edits.label, hint: (name) => copy.common.permissions.edits.hint(name) },
  { id: 'auto', label: copy.common.permissions.auto.label, hint: (name) => copy.common.permissions.auto.hint(name) }
];

/** What a chat is for: `work` (documents, artifacts, research) or `code` (a coding agent in a folder). Fixed when the chat is created. */
export type ThreadMode = 'work' | 'code';

export const THREAD_MODES: { id: ThreadMode; label: string; hint: string }[] = [
  { id: 'work', label: copy.common.modes.work.label, hint: copy.common.modes.work.hint },
  { id: 'code', label: copy.common.modes.code.label, hint: copy.common.modes.code.hint }
];

export interface SandboxConfig {
  /** When true, commands run inside the OS sandbox. Fails closed if unavailable. */
  enabled: boolean;
  /** When true, sandboxed commands may access the network. Off by default. */
  network: boolean;
  /** With `network` off: commands can still reach package registries (npm, PyPI, Maven and others) through a filtering proxy. */
  registries?: boolean;
}

/** A waiting message handed to a run that is under way. `record` puts it in the transcript, at its place in the run's stream. */
export interface Steer {
  content: string | unknown[];
  record: () => void;
}

/** A tool call whose text is shown while it is written: the arguments that hold the text, and who it is for. */
export interface StreamedText {
  text: string;
  to?: string;
}

/** An agent with a part to play works alone (it has no sub-agents), with a prompt and tools of its own. */
export interface RunRole {
  id: string;
  /** Added after the chat's own prompt. */
  prompt: string;
  /** The only tools it is offered. */
  tools: readonly string[];
  /** The tools that write a message, by name: their text is reported as `message_draft` while it grows. */
  streamedText?: Readonly<Record<string, StreamedText>>;
}

export interface RunOptions {
  /** Text added to the system prompt by run hooks (`contrib/` features). */
  promptExtra?: string;
  threadId: string;
  workspace: string;
  /** The project's added folders that exist now, as absolute paths. */
  folders?: string[];
  /** The added folders may be read but not changed (a chat that works in a copy of the main folder). */
  readOnlyFolders?: boolean;
  /** Added folders that could not be found, so the agent can say so. */
  missingFolders?: string[];
  /** Instructions of the chat's project, added to the system prompt. */
  instructions?: string;
  model: string; // "provider:model", resolved with initChatModel
  permission?: PermissionMode; // defaults to DEFAULT_PERMISSION_MODE
  mode?: ThreadMode; // defaults to work
  sandbox?: SandboxConfig;
  /** A Code chat with Orchestrator on: `model` is its Design model, and helpers run on the other roles' models. */
  isOrchestrated?: boolean;
  /** The chat's agent has a part to play in a feature, instead of being the app's own assistant. */
  role?: RunRole;
  /**
   * Messages the user sent since the run began, asked for after each round of tool calls. With `task`, those for the
   * sub-agent of that `task` call.
   */
  steer?: (task?: string) => Promise<Steer[]>;
}
