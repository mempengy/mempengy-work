/**
 * The one place that says what a tool call may do: run on its own (`allow`), wait for the user (`ask`) or be refused (`deny`).
 * Everything that enforces a rule reads from here: the approval middleware, the plan guard, the tool list of each chat type and
 * the sub-agents' read-only tool set. Hard limits (the workspace confinement of the file backend, the `.git` block, the OS sandbox)
 * stay where they are enforced; this table only describes them.
 *
 * Shape: the tool is the resource, its `effect` is the action class, the chat (type, permission mode, plan state) is the principal,
 * and `Context` holds facts computed from the call's arguments (network, sensitive path, read-only command, allowlist match).
 */
import { manifests } from '../../contrib/shared';
import { mergeUnique } from './contrib';
import type { PermissionMode, ThreadMode } from './events';

/** What a tool can do to the world. Every tool has exactly one. */
export type Effect =
  | 'read' // looks at the workspace, git history or a running job
  | 'internal' // app-owned content and control: artifacts, todos, questions, browser tabs
  | 'web' // reads the internet
  | 'browser-act' // clicks or types on a real page
  | 'screen-read' // looks at another app's windows
  | 'computer-act' // clicks, types or opens things in another app
  | 'workspace-write' // writes files inside the workspace
  | 'document-write' // saves a Word or Excel file in the workspace (never a path that runs or holds secrets)
  | 'shell' // runs a command; the context decides how risky
  | 'process' // stops something that is already running
  | 'repo-change' // git writes, workers, project instructions
  | 'persist' // lasts beyond this chat (memory)
  | 'external' // MCP tools and anything unclassified: the effects are unknown
  | 'spend'; // starts work that costs the user money: always asks, in every mode; plan mode refuses it

export type Decision = 'allow' | 'ask' | 'deny';

const BOTH: ThreadMode[] = ['work', 'code'];
const CODE: ThreadMode[] = ['code'];
const WORK: ThreadMode[] = ['work'];

/** Groups of tools that are handled alike beyond what they may do, so no list of names is kept elsewhere. */
export type Category =
  | 'edit' // changes the text of one file, named by `pathArg`
  | 'command' // runs the shell command in its `command` argument
  | 'artifact'; // works on the chat's artifacts

interface Entry {
  effect: Effect;
  category?: Category;
  /** The argument that names the file an `edit` changes. */
  pathArg?: string;
  /** Chat types that get the tool. */
  chats: ThreadMode[];
  /** Sub-agents that only read (explorer, reviewer) may use it. */
  subagentRead?: true;
}

const t = (effect: Effect, chats: ThreadMode[] = BOTH, subagentRead?: true): Entry => ({ effect, chats, ...(subagentRead ? { subagentRead } : {}) });
const artifact = (): Entry => ({ ...t('internal'), category: 'artifact' });
const command = (): Entry => ({ ...t('shell'), category: 'command' });
const edit = (pathArg: string, chats?: ThreadMode[]): Entry => ({ ...t('workspace-write', chats), category: 'edit', pathArg });

/** The entries of the tools `contrib/` features add, one table per feature. */
const contributed: Record<string, Entry>[] = manifests.map((m) =>
  Object.fromEntries(Object.entries(m.tools ?? {}).map(([name, { effect, chats, subagentRead }]) => [name, t(effect, chats, subagentRead)]))
);

/** Every tool the app registers, from the framework's file tools to the browser's. */
const CORE: Record<string, Entry> = {
  // Reading
  ls: t('read', BOTH, true),
  read_file: t('read', BOTH, true),
  glob: t('read', BOTH, true),
  grep: t('read', BOTH, true),
  read_document: t('read', BOTH, true),
  search: t('read', CODE, true),
  find_files: t('read', CODE, true),
  ast_search: t('read', CODE, true),
  symbols: t('read', CODE, true),
  definition: t('read', CODE, true),
  references: t('read', CODE, true),
  git_status: t('read', CODE, true),
  git_diff: t('read', CODE, true),
  git_log: t('read', CODE, true),
  git_show: t('read', CODE, true),
  git_blame: t('read', CODE, true),
  worker_status: t('read', CODE),
  bash_output: t('read'),
  bash_status: t('read'),

  // Content and control inside the app
  write_todos: t('internal'),
  task: t('internal'),
  ask_user: t('internal'),
  exit_plan: t('internal', CODE),
  use_tools: t('internal'),
  artifact_create: artifact(),
  artifact_read: artifact(),
  artifact_lint: artifact(),
  artifact_edit: artifact(),
  artifact_list: artifact(),
  artifact_rename: artifact(),
  artifact_section: artifact(),
  artifact_comments: artifact(),
  artifact_comment_add: artifact(),
  artifact_comment_reply: artifact(),
  artifact_comment_resolve: artifact(),
  artifact_claim: artifact(),
  artifact_release: artifact(),
  a2ui_create: artifact(),
  a2ui_show: artifact(),
  a2ui_update: artifact(),
  flow_create: artifact(),
  flow_update: artifact(),
  flow_patch: artifact(),
  html_create: artifact(),
  html_update: artifact(),
  show_image: t('internal'),
  show_frame: t('internal'),
  office_create: artifact(),
  office_find: artifact(),
  office_outline: artifact(),
  office_preview: artifact(),
  office_read: artifact(),
  office_replace: artifact(),
  pptx_edit: artifact(),
  pptx_replace_slide: artifact(),
  xlsx_write: artifact(),
  browser_list_tabs: t('internal'),
  browser_show: t('internal'),
  browser_hide: t('internal'),
  browser_close_tab: t('internal'),

  // The web
  web_search: t('web'),
  web_fetch: t('web'),
  browser_navigate: t('web'),
  browser_open_tab: t('web'),
  browser_snapshot: t('web'),
  browser_extract_text: t('web'),
  browser_click: t('browser-act'),
  browser_type: t('browser-act'),

  // Other apps on this computer (off unless switched on)
  computer_list: t('screen-read'),
  computer_look: t('screen-read'),
  computer_zoom: t('screen-read'),
  computer_open_app: t('computer-act'),
  computer_click: t('computer-act'),
  computer_drag: t('computer-act'),
  computer_scroll: t('computer-act'),
  computer_type: t('computer-act'),
  computer_key: t('computer-act'),
  computer_set_value: t('computer-act'),

  // Files in the workspace
  write_file: edit('file_path'),
  edit_file: edit('file_path'),
  multi_edit: edit('path', CODE),
  write_docx: t('document-write'),
  write_xlsx: t('document-write'),

  // Commands
  bash: command(),
  bash_start: command(),
  run_checks: t('shell', CODE),
  bash_kill: t('process'),

  // The repository
  git_add: t('repo-change', CODE),
  git_commit: t('repo-change', CODE),
  git_switch: t('repo-change', CODE),
  spawn_worker: t('repo-change', CODE),
  worker_merge: t('repo-change', CODE),
  worker_discard: t('repo-change', CODE),
  propose_instructions: t('repo-change', CODE),

  // Huddles: the members' calls, and the facilitator's. Starting or adding an expert costs the user money and always asks.
  huddle_post: t('internal', WORK),
  huddle_ask: t('internal', WORK),
  huddle_reply: t('internal', WORK),
  huddle_done: t('internal', WORK),
  huddle_suggest: t('internal', WORK),
  huddle_start: t('spend', WORK),
  huddle_add: t('spend', WORK),
  huddle_experts: t('internal', WORK),
  huddle_hatch: t('internal', WORK), // only defines an expert; the start or the add that brings it in asks
  huddle_tell: t('internal', WORK),
  huddle_remove: t('internal', WORK),
  huddle_end: t('internal', WORK),

  // Kept across chats
  memory_save: t('persist'),
  memory_forget: t('internal') // forgetting never asked; kept as it was
};

export const TOOLS: Record<string, Entry> = mergeUnique('Tool', CORE, ...contributed);

/** Facts about one call, computed from its arguments and the chat's settings before deciding. */
export interface Context {
  mode: PermissionMode;
  planning: boolean;
  sandboxOn: boolean;
  /** The call asks for the network, and neither the settings nor this chat already allow it. */
  network: boolean;
  unsandboxed: boolean;
  /** The file it writes later runs as a command or holds secrets. */
  sensitivePath: boolean;
  /** A `bash` command that only looks at things. */
  readOnly: boolean;
  /** The project's allowlist covers the command. */
  allowlisted: boolean;
  /** The command cannot be undone from a snapshot or sends data to another machine (see `destructiveCommand`). */
  destructive: boolean;
  /** The chat was already allowed the app the call names (or listing apps). */
  appGranted: boolean;
}

type Cell = Decision | ((c: Context) => Decision);

/** What each kind of action does in each permission mode. */
const MATRIX: Record<Effect, Record<PermissionMode, Cell>> = {
  read: { ask: 'allow', edits: 'allow', auto: 'allow' },
  internal: { ask: 'allow', edits: 'allow', auto: 'allow' },
  web: { ask: 'allow', edits: 'allow', auto: 'allow' },
  'browser-act': { ask: 'allow', edits: 'allow', auto: 'allow' },
  'screen-read': { ask: 'allow', edits: 'allow', auto: 'allow' },
  'computer-act': { ask: 'allow', edits: 'allow', auto: 'allow' },
  'workspace-write': { ask: 'ask', edits: (c) => (c.sensitivePath ? 'ask' : 'allow'), auto: 'allow' },
  'document-write': { ask: 'ask', edits: 'allow', auto: 'allow' },
  shell: {
    ask: (c) => (c.sandboxOn && c.allowlisted && !c.destructive ? 'allow' : 'ask'),
    edits: (c) => (!c.sandboxOn || c.unsandboxed || c.network || c.destructive ? 'ask' : 'allow'),
    auto: 'allow'
  },
  process: { ask: 'allow', edits: 'allow', auto: 'allow' },
  'repo-change': { ask: 'ask', edits: 'ask', auto: 'allow' },
  persist: { ask: 'ask', edits: 'ask', auto: 'allow' },
  external: { ask: 'ask', edits: 'ask', auto: 'allow' },
  spend: { ask: 'ask', edits: 'ask', auto: 'ask' }
};

/** Plan mode comes first. `pass` leaves the call to the permission mode; anything else decides it whatever the mode is. */
type PlanCell = Decision | 'pass' | ((c: Context) => Decision | 'pass');
const PLAN: Partial<Record<Effect, PlanCell>> = {
  'computer-act': 'deny',
  'browser-act': 'deny',
  'workspace-write': 'deny',
  'document-write': 'deny',
  // A command that only reads may run, inside the sandbox; the permission mode still decides whether it asks.
  shell: (c) => (c.readOnly && !c.unsandboxed ? 'pass' : 'deny'),
  process: 'deny',
  'repo-change': 'deny',
  // The effects of an MCP tool are unknown, so it asks in every mode, auto included.
  external: 'ask',
  spend: 'deny'
};

const resolve = (cell: Cell, c: Context): Decision => (typeof cell === 'function' ? cell(c) : cell);

/** A tool with no entry counts as external, so it asks instead of running freely. */
export const effectOf = (tool: string): Effect => TOOLS[tool]?.effect ?? 'external';

export const categoryOf = (tool: string): Category | undefined => (Object.hasOwn(TOOLS, tool) ? TOOLS[tool].category : undefined);

/** The file an edit changes, as the agent wrote it. Undefined for any other tool, and when the call names none. */
export function editedPath(tool: string, args: Record<string, unknown> | undefined): string | undefined {
  const arg = categoryOf(tool) === 'edit' ? TOOLS[tool].pathArg : undefined;
  const path = arg && args?.[arg];

  return typeof path === 'string' && path ? path : undefined;
}

/** Whether a chat of this type is given the tool. A tool with no entry is given to every chat. */
export const offeredIn = (tool: string, chat: ThreadMode): boolean => !TOOLS[tool] || TOOLS[tool].chats.includes(chat);

export function decide(tool: string, chat: ThreadMode, c: Context): Decision {
  if (!offeredIn(tool, chat)) {
    return 'deny';
  }

  const effect = effectOf(tool);
  const cell = c.planning ? PLAN[effect] : undefined;
  const plan = cell === undefined ? 'pass' : typeof cell === 'function' ? cell(c) : cell;

  return plan === 'pass' ? resolve(MATRIX[effect][c.mode], c) : plan;
}

/** True when the effect asks in this mode whatever the arguments are, so no per-call check is needed. */
export const alwaysAsks = (effect: Effect, mode: PermissionMode): boolean => MATRIX[effect][mode] === 'ask';

/** True when the effect could ask in this mode for some call. */
export function mayAsk(effect: Effect, mode: PermissionMode): boolean {
  const cell = MATRIX[effect][mode];
  if (typeof cell !== 'function') {
    return cell === 'ask';
  }

  for (let bits = 0; bits < 128; bits++) {
    const b = (n: number) => !!(bits & (1 << n));
    if (
      cell({
        mode,
        planning: false,
        sandboxOn: b(0),
        network: b(1),
        unsandboxed: b(2),
        sensitivePath: b(3),
        readOnly: false,
        allowlisted: b(4),
        destructive: b(5),
        appGranted: b(6)
      }) === 'ask'
    ) {
      return true;
    }
  }

  return false;
}

/** True when plan mode makes the effect ask for some call, whatever the permission mode. */
export function planMayAsk(effect: Effect): boolean {
  const cell = PLAN[effect];
  if (cell === undefined) {
    return false;
  }

  if (typeof cell !== 'function') {
    return cell === 'ask';
  }

  const c: Context = {
    mode: 'auto',
    planning: true,
    sandboxOn: true,
    network: false,
    unsandboxed: false,
    sensitivePath: false,
    readOnly: false,
    allowlisted: false,
    destructive: false,
    appGranted: false
  };

  return [true, false].some((readOnly) => cell({ ...c, readOnly }) === 'ask');
}

/** The tools of this effect, for the lists derived from the table. */
export const toolsWithEffect = (...effects: Effect[]): string[] => Object.keys(TOOLS).filter((n) => effects.includes(TOOLS[n].effect));

/** Tools only code chats get. */
export const CODE_ONLY_TOOLS: string[] = Object.keys(TOOLS).filter((n) => !TOOLS[n].chats.includes('work'));

/** What a sub-agent that only reads may use. */
export const READ_ONLY_TOOLS: string[] = Object.keys(TOOLS).filter((n) => TOOLS[n].subagentRead);

/** Tools plan mode refuses (the shell is refused unless the command only reads). */
export const PLAN_REFUSED_TOOLS: string[] = Object.keys(TOOLS).filter((n) => PLAN[TOOLS[n].effect]);

/** The whole matrix as rows, for help text and for the snapshot test. */
export function describeMatrix(): { effect: Effect; ask: string; edits: string; auto: string; plan: string }[] {
  const show = (cell: Cell | PlanCell) => (typeof cell === 'function' ? 'depends' : cell);

  return (Object.keys(MATRIX) as Effect[]).map((effect) => ({
    effect,
    ask: show(MATRIX[effect].ask),
    edits: show(MATRIX[effect].edits),
    auto: show(MATRIX[effect].auto),
    plan: PLAN[effect] ? show(PLAN[effect]!) : '-'
  }));
}

/** Plain-language names for the effects that can ask. Reading, in-app work, the web and stopping tasks always run, so they are not listed. */
const LABELS: Partial<Record<Effect, string>> = {
  'workspace-write': 'Editing workspace files',
  'document-write': 'Saving Word and Excel files',
  shell: 'Running commands',
  'browser-act': 'Clicking and typing on web pages',
  'repo-change': 'Git changes and workers',
  persist: 'Saving to memory',
  external: 'Connector (MCP) tools'
};

/** What is left to the call, for the effects that sometimes ask. */
const EXCEPT: Partial<Record<Effect, Partial<Record<PermissionMode, string>>>> = {
  'workspace-write': { edits: 'asks only for config, CI and secret files' },
  shell: { ask: 'runs commands on the project’s allowlist', edits: 'asks for network access, leaving the sandbox, or commands like git push' }
};

/** For the permission picker: what runs by itself, what asks and what depends on the call, in this mode, from the same table the agent is held to. */
export function summarize(mode: PermissionMode): { label: string; status: 'runs' | 'asks' | 'mixed'; except?: string }[] {
  return (Object.keys(LABELS) as Effect[]).map((effect) => ({
    label: LABELS[effect]!,
    status: !mayAsk(effect, mode) ? 'runs' : alwaysAsks(effect, mode) ? 'asks' : 'mixed',
    except: EXCEPT[effect]?.[mode]
  }));
}
