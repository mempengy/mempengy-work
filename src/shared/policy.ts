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
import { COMPUTER_TOOL_EFFECTS } from './computer';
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
  | 'computer-access' // asks the user to let the chat use the computer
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

const entry = (effect: Effect, chats: ThreadMode[] = BOTH, subagentRead?: true): Entry => ({ effect, chats, ...(subagentRead ? { subagentRead } : {}) });
const artifact = (): Entry => ({ ...entry('internal'), category: 'artifact' });
const command = (): Entry => ({ ...entry('shell'), category: 'command' });
const edit = (pathArg: string, chats?: ThreadMode[]): Entry => ({ ...entry('workspace-write', chats), category: 'edit', pathArg });

/** The entries of the tools `contrib/` features add, one table per feature. */
const contributed: Record<string, Entry>[] = manifests.map((manifest) =>
  Object.fromEntries(Object.entries(manifest.tools ?? {}).map(([name, { effect, chats, subagentRead }]) => [name, entry(effect, chats, subagentRead)]))
);

const computerEntries = Object.fromEntries(Object.entries(COMPUTER_TOOL_EFFECTS).map(([name, effect]) => [name, entry(effect)]));

/** Every tool the app registers, from the framework's file tools to the browser's. */
const CORE: Record<string, Entry> = {
  // Reading
  ls: entry('read', BOTH, true),
  read_file: entry('read', BOTH, true),
  glob: entry('read', BOTH, true),
  grep: entry('read', BOTH, true),
  read_document: entry('read', BOTH, true),
  search: entry('read', CODE, true),
  find_files: entry('read', CODE, true),
  ast_search: entry('read', CODE, true),
  symbols: entry('read', CODE, true),
  definition: entry('read', CODE, true),
  references: entry('read', CODE, true),
  git_status: entry('read', CODE, true),
  git_diff: entry('read', CODE, true),
  git_log: entry('read', CODE, true),
  git_show: entry('read', CODE, true),
  git_blame: entry('read', CODE, true),
  worker_status: entry('read', CODE),
  bash_output: entry('read'),
  bash_status: entry('read'),

  // Content and control inside the app
  write_todos: entry('internal'),
  task: entry('internal'),
  ask_user: entry('internal'),
  exit_plan: entry('internal', CODE),
  use_tools: entry('internal'),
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
  show_image: entry('internal'),
  show_frame: entry('internal'),
  office_create: artifact(),
  office_find: artifact(),
  office_outline: artifact(),
  office_preview: artifact(),
  office_read: artifact(),
  office_replace: artifact(),
  pptx_edit: artifact(),
  pptx_replace_slide: artifact(),
  xlsx_write: artifact(),
  browser_list_tabs: entry('internal'),
  browser_show: entry('internal'),
  browser_hide: entry('internal'),
  browser_close_tab: entry('internal'),

  // The web
  web_search: entry('web'),
  web_fetch: entry('web'),
  browser_navigate: entry('web'),
  browser_open_tab: entry('web'),
  browser_snapshot: entry('web'),
  browser_extract_text: entry('web'),
  browser_click: entry('browser-act'),
  browser_type: entry('browser-act'),

  // Other apps on this computer (each chat asks first)
  ...computerEntries,

  // Files in the workspace
  write_file: edit('file_path'),
  edit_file: edit('file_path'),
  multi_edit: edit('path', CODE),
  write_docx: entry('document-write'),
  write_xlsx: entry('document-write'),

  // Commands
  bash: command(),
  bash_start: command(),
  run_checks: entry('shell', CODE),
  bash_kill: entry('process'),

  // The repository
  git_add: entry('repo-change', CODE),
  git_commit: entry('repo-change', CODE),
  git_switch: entry('repo-change', CODE),
  spawn_worker: entry('repo-change', CODE),
  worker_merge: entry('repo-change', CODE),
  worker_discard: entry('repo-change', CODE),
  propose_instructions: entry('repo-change', CODE),

  // Huddles: the members' calls, and the facilitator's. Starting or adding an expert costs the user money and always asks.
  huddle_post: entry('internal', WORK),
  huddle_ask: entry('internal', WORK),
  huddle_reply: entry('internal', WORK),
  huddle_done: entry('internal', WORK),
  huddle_suggest: entry('internal', WORK),
  huddle_start: entry('spend', WORK),
  huddle_add: entry('spend', WORK),
  huddle_experts: entry('internal', WORK),
  huddle_hatch: entry('internal', WORK), // only defines an expert; the start or the add that brings it in asks
  huddle_tell: entry('internal', WORK),
  huddle_remove: entry('internal', WORK),
  huddle_end: entry('internal', WORK),

  // Kept across chats
  memory_save: entry('persist'),
  memory_forget: entry('internal') // forgetting never asked; kept as it was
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
  /** The call asks for the computer, and the user has to answer. */
  needsComputerAccess: boolean;
}

type Cell = Decision | ((context: Context) => Decision);

const askForComputer: Cell = (context) => (context.needsComputerAccess ? 'ask' : 'allow');

/** What each kind of action does in each permission mode. */
const MATRIX: Record<Effect, Record<PermissionMode, Cell>> = {
  read: { ask: 'allow', edits: 'allow', auto: 'allow' },
  internal: { ask: 'allow', edits: 'allow', auto: 'allow' },
  web: { ask: 'allow', edits: 'allow', auto: 'allow' },
  'browser-act': { ask: 'allow', edits: 'allow', auto: 'allow' },
  'screen-read': { ask: 'allow', edits: 'allow', auto: 'allow' },
  'computer-act': { ask: 'allow', edits: 'allow', auto: 'allow' },
  // The card shows in every mode, auto included: it is what stands between a chat and the desktop.
  'computer-access': { ask: askForComputer, edits: askForComputer, auto: askForComputer },
  'workspace-write': { ask: 'ask', edits: (context) => (context.sensitivePath ? 'ask' : 'allow'), auto: 'allow' },
  'document-write': { ask: 'ask', edits: 'allow', auto: 'allow' },
  shell: {
    ask: (context) => (context.sandboxOn && context.allowlisted && !context.destructive ? 'allow' : 'ask'),
    edits: (context) => (!context.sandboxOn || context.unsandboxed || context.network || context.destructive ? 'ask' : 'allow'),
    auto: 'allow'
  },
  process: { ask: 'allow', edits: 'allow', auto: 'allow' },
  'repo-change': { ask: 'ask', edits: 'ask', auto: 'allow' },
  persist: { ask: 'ask', edits: 'ask', auto: 'allow' },
  external: { ask: 'ask', edits: 'ask', auto: 'allow' },
  spend: { ask: 'ask', edits: 'ask', auto: 'ask' }
};

/** Plan mode comes first. `pass` leaves the call to the permission mode; anything else decides it whatever the mode is. */
type PlanCell = Decision | 'pass' | ((context: Context) => Decision | 'pass');
const PLAN: Partial<Record<Effect, PlanCell>> = {
  'computer-act': 'deny',
  'browser-act': 'deny',
  'workspace-write': 'deny',
  'document-write': 'deny',
  // A command that only reads may run, inside the sandbox; the permission mode still decides whether it asks.
  shell: (context) => (context.readOnly && !context.unsandboxed ? 'pass' : 'deny'),
  process: 'deny',
  'repo-change': 'deny',
  // The effects of an MCP tool are unknown, so it asks in every mode, auto included.
  external: 'ask',
  spend: 'deny'
};

const resolve = (cell: Cell, context: Context): Decision => (typeof cell === 'function' ? cell(context) : cell);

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

export function decide(tool: string, chat: ThreadMode, context: Context): Decision {
  if (!offeredIn(tool, chat)) {
    return 'deny';
  }

  const effect = effectOf(tool);
  const cell = context.planning ? PLAN[effect] : undefined;
  const plan = (typeof cell === 'function' ? cell(context) : cell) ?? 'pass';

  return plan === 'pass' ? resolve(MATRIX[effect][context.mode], context) : plan;
}

/** True when the effect asks in this mode whatever the arguments are, so no per-call check is needed. */
export const alwaysAsks = (effect: Effect, mode: PermissionMode): boolean => MATRIX[effect][mode] === 'ask';

/** True when the effect could ask in this mode for some call. */
export function mayAsk(effect: Effect, mode: PermissionMode): boolean {
  const cell = MATRIX[effect][mode];
  if (typeof cell !== 'function') {
    return cell === 'ask';
  }

  for (let bits = 0; bits < 256; bits++) {
    const bit = (tool: number) => !!(bits & (1 << tool));
    if (
      cell({
        mode,
        planning: false,
        sandboxOn: bit(0),
        network: bit(1),
        unsandboxed: bit(2),
        sensitivePath: bit(3),
        readOnly: false,
        allowlisted: bit(4),
        destructive: bit(5),
        appGranted: bit(6),
        needsComputerAccess: bit(7)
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

  const context: Context = {
    mode: 'auto',
    planning: true,
    sandboxOn: true,
    network: false,
    unsandboxed: false,
    sensitivePath: false,
    readOnly: false,
    allowlisted: false,
    destructive: false,
    appGranted: false,
    needsComputerAccess: false
  };

  return [true, false].some((readOnly) => cell({ ...context, readOnly }) === 'ask');
}

/** The tools of this effect, for the lists derived from the table. */
export const toolsWithEffect = (...effects: Effect[]): string[] => Object.keys(TOOLS).filter((tool) => effects.includes(TOOLS[tool].effect));

/** Tools only code chats get. */
export const CODE_ONLY_TOOLS: string[] = Object.keys(TOOLS).filter((tool) => !TOOLS[tool].chats.includes('work'));

/** What a sub-agent that only reads may use. */
export const READ_ONLY_TOOLS: string[] = Object.keys(TOOLS).filter((tool) => TOOLS[tool].subagentRead);

/** Tools plan mode refuses (the shell is refused unless the command only reads). */
export const PLAN_REFUSED_TOOLS: string[] = Object.keys(TOOLS).filter((tool) => PLAN[TOOLS[tool].effect]);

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

/** For an effect that can ask: every time, or only for some calls. */
const askingStatus = (effect: Effect, mode: PermissionMode) => (alwaysAsks(effect, mode) ? 'asks' : 'mixed');

/** For the permission picker: what runs by itself, what asks and what depends on the call, in this mode, from the same table the agent is held to. */
export function summarize(mode: PermissionMode): { label: string; status: 'runs' | 'asks' | 'mixed'; except?: string }[] {
  return (Object.keys(LABELS) as Effect[]).map((effect) => ({
    label: LABELS[effect]!,
    status: mayAsk(effect, mode) ? askingStatus(effect, mode) : 'runs',
    except: EXCEPT[effect]?.[mode]
  }));
}
