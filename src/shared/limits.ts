/**
 * How a long run is kept in check, in one place, the way `policy.ts` is the one place for what may run unasked.
 *
 * Three mechanisms act on tool calls and each needs to know what a tool is for:
 *  - the loop guard notes, then refuses, a call that keeps giving the same result;
 *  - old-result clearing drops a result the model can fetch again;
 *  - the run budget stops a run that has spent too much and asks.
 * The first two read the per-tool table `LIMITS`; the budget and the guard's thresholds read `RUN_LIMITS`, per chat type.
 * A test requires a row for every tool in the policy table, so a new tool cannot ship without a decision here.
 */
import { manifests } from '../../contrib/shared';
import { mergeUnique } from './contrib';
import type { ThreadMode } from './events';

export interface Limits {
  /** `guard`: the same call with the same result again and again is a loop. `free`: repeating is normal (polling, plans, page actions). */
  repeat: 'guard' | 'free';
  /** A successful call changes the project or a document, so what earlier calls returned may no longer be true: the loop guard starts over. */
  changes?: true;
  /** The result can be had again by calling the tool, so an old one may be dropped from the history sent to the model. */
  rereadable?: true;
}

/** Looks at something and gives it back: guarded, and an old result can be dropped. */
const reads = (): Limits => ({ repeat: 'guard', rereadable: true });
/** Reads something that is meant to be asked again and again (a job's output, a page), so it is never flagged; old results can still be dropped. */
const polls = (): Limits => ({ repeat: 'free', rereadable: true });
/** Runs a command: guarded, and an old result can be dropped. */
const runs = (): Limits => ({ repeat: 'guard', rereadable: true });
/** Changes the project or a document. A failing one is still guarded: the same edit that cannot apply five times is a stuck run. */
const edits = (): Limits => ({ repeat: 'guard', changes: true });
/** Repeating it is normal, and its result is not worth fetching again. */
const free = (): Limits => ({ repeat: 'free' });
/** Guarded, and its result stays in the history. */
const once = (): Limits => ({ repeat: 'guard' });

const CORE: Record<string, Limits> = {
  // Reading
  ls: reads(),
  read_file: reads(),
  glob: reads(),
  grep: reads(),
  read_document: reads(),
  search: reads(),
  find_files: reads(),
  ast_search: reads(),
  symbols: reads(),
  definition: reads(),
  references: reads(),
  git_status: reads(),
  git_diff: reads(),
  git_log: reads(),
  git_show: reads(),
  git_blame: reads(),
  worker_status: free(),
  bash_output: polls(),
  bash_status: polls(),
  // Other apps: looking again is normal, and an old look can be had again
  computer_request_access: free(),
  computer_list: polls(),
  computer_look: polls(),
  computer_zoom: polls(),
  computer_open_app: free(),
  computer_click: free(),
  computer_drag: free(),
  computer_scroll: free(),
  computer_type: free(),
  computer_key: free(),
  computer_set_value: free(),
  computer_do: free(),
  computer_menu: free(),
  // Other chats: their status and latest turns move on, so looking again is normal
  chat_list: polls(),
  chat_search: reads(),
  chat_read: polls(),
  // Documents, artifacts and Office files
  artifact_read: reads(),
  artifact_lint: reads(),
  artifact_list: reads(),
  artifact_comments: reads(),
  office_read: reads(),
  office_outline: reads(),
  office_find: reads(),
  office_preview: once(),
  artifact_claim: once(),
  artifact_release: once(),
  artifact_create: edits(),
  artifact_edit: edits(),
  artifact_rename: edits(),
  artifact_section: edits(),
  artifact_block: edits(),
  artifact_comment_add: edits(),
  artifact_comment_reply: edits(),
  artifact_comment_resolve: edits(),
  office_create: edits(),
  office_replace: edits(),
  pptx_edit: edits(),
  pptx_replace_slide: edits(),
  xlsx_write: edits(),
  write_docx: edits(),
  write_xlsx: edits(),
  // Visuals
  a2ui_create: edits(),
  a2ui_update: edits(),
  a2ui_show: free(),
  show_image: free(),
  show_frame: free(),
  flow_create: edits(),
  flow_update: edits(),
  flow_patch: edits(),
  huddle_post: once(),
  huddle_ask: once(),
  huddle_reply: once(),
  huddle_ask_user: once(),
  huddle_user_answered: once(),
  huddle_done: once(),
  huddle_suggest: once(),
  huddle_start: once(),
  huddle_add: once(),
  huddle_hatch: once(),
  huddle_experts: free(),
  huddle_tell: once(),
  huddle_remove: once(),
  huddle_end: once(),
  html_create: edits(),
  html_update: edits(),
  // Files in the workspace
  write_file: edits(),
  edit_file: edits(),
  multi_edit: edits(),
  // Shell and processes
  bash: runs(),
  bash_start: once(),
  bash_kill: edits(),
  run_checks: runs(),
  // Git and workers
  git_add: edits(),
  git_commit: edits(),
  git_switch: edits(),
  spawn_worker: edits(),
  worker_merge: edits(),
  worker_discard: edits(),
  propose_instructions: once(),
  // The web and the browser. The page changes under the agent, so none of its actions is a loop by repetition alone.
  web_search: reads(),
  web_fetch: reads(),
  browser_navigate: free(),
  browser_click: free(),
  browser_screenshot: free(),
  browser_scroll: free(),
  browser_back: free(),
  browser_wait: free(),
  browser_key: free(),
  browser_select: free(),
  browser_do: free(),
  browser_type: free(),
  browser_snapshot: polls(),
  browser_extract_text: polls(),
  browser_list_tabs: free(),
  browser_open_tab: free(),
  browser_show: free(),
  browser_hide: free(),
  browser_close_tab: free(),
  // The agent's own housekeeping
  write_todos: free(),
  task: free(),
  ask_user: free(),
  exit_plan: free(),
  use_tools: once(),
  memory_save: free(),
  memory_forget: free(),
  // Skills, plugins and connectors
  extensions_list: reads(),
  skill_read: reads(),
  skill_preview: once(),
  plugin_inspect: once(),
  skill_create: edits(),
  skill_set: edits(),
  plugin_set: edits(),
  marketplace_refresh: edits(),
  skill_install: edits(),
  skill_remove: edits(),
  plugin_add: edits(),
  plugin_remove: edits(),
  marketplace_add: edits(),
  marketplace_remove: edits(),
  connector_add: edits(),
  connector_remove: edits()
};

export const LIMITS: Record<string, Limits> = mergeUnique(
  'Tool',
  CORE,
  ...manifests.map((manifest) => Object.fromEntries(Object.entries(manifest.tools ?? {}).map(([name, tool]) => [name, tool.limits])))
);

/** A tool the table does not name (a connector's): guarded, never cleared, never taken to change anything. */
export const limitsOf = (tool: string): Limits => LIMITS[tool] ?? once();

export interface RunLimits {
  /** Tokens one run may use before it asks whether to go on. Null: no ceiling. */
  tokens: number | null;
  /** The same call with the same result this many times in a row: a note is added to the result. */
  warnAt: number;
  /** This many times: the next identical call is refused. Null: it is never refused, and the note is added every time from `warnAt` on. */
  refuseAt: number | null;
}

/**
 * Per chat type. Work chats start with the note only and no ceiling: nobody has measured what a normal Work run costs, and a refusal
 * or a stop that is wrong there interrupts a person's document. Set them once there is data.
 */
export const RUN_LIMITS: Record<ThreadMode, RunLimits> = {
  /** About forty calls on a full 100k-token window. */
  code: { tokens: 4_000_000, warnAt: 3, refuseAt: 5 },
  work: { tokens: null, warnAt: 3, refuseAt: null }
};
