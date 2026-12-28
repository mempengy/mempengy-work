/**
 * The one place that says what a tool call may do: run on its own (`allow`), wait for the user (`ask`) or be refused (`deny`).
 * Everything that enforces a rule reads from here: the approval middleware, the plan guard, the tool list of each chat type and
 * the sub-agents' read-only tool set. Hard limits (the workspace confinement of the file backend, the `.git` block, the OS sandbox)
 * stay where they are enforced; this table only describes them.
 *
 * Shape: the tool is the resource, its `effect` is the action class, the chat (type, permission mode, plan state) is the principal,
 * and `Context` holds facts computed from the call's arguments (network, sensitive path, read-only command, allowlist match).
 */
import { manifests } from './features/registry';
import { mergeUnique } from './contrib';
import { SETUP_TOOL_EFFECTS } from './setup-tools';
import type { PermissionMode, ThreadMode } from './events';

/** What a tool can do to the world. Every tool has exactly one. */
export type Effect =
  | 'read' // looks at the workspace, git history or a running job
  | 'internal' // app-owned content and control: artifacts, todos, questions, tabs
  | 'web' // reads the internet
  | 'ui-read' // looks at a page or another app's windows
  | 'ui-act' // clicks, types or opens things in a page or another app
  | 'ui-access' // asks the user to let the chat reach their apps
  | 'workspace-write' // writes files inside the workspace
  | 'document-write' // saves a Word or Excel file in the workspace (never a path that runs or holds secrets)
  | 'shell' // runs a command; the context decides how risky
  | 'process' // stops something that is already running
  | 'repo-change' // git writes, workers, project instructions
  | 'persist' // lasts beyond this chat (memory)
  | 'customize' // changes how later chats behave with what is already there: writes a skill, turns things on or off
  | 'git-access' // asks to let a chat use the user's saved git credential for a host: asks until this chat was allowed, in every mode
  | 'provision' // asks to start a computer for the project: asks until the administrator's policy lets it run without asking
  | 'install' // brings in or deletes skills, plugins, marketplaces and connectors: asks in every mode
  | 'external' // MCP tools and anything unclassified: the effects are unknown
  | 'spend'; // starts work that costs the user money: always asks, in every mode; plan mode refuses it

export type Decision = 'allow' | 'ask' | 'deny';

const BOTH: ThreadMode[] = ['work', 'code'];
const CODE: ThreadMode[] = ['code'];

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
  /** The builder helper may use it, and a feature that gave it says how it reads. */
  readsOnly?: true;
  /** The researcher helper gets it. */
  forResearch?: true;
  /** A line for the reviewer helper's prompt. */
  forReview?: string;
  /** A short Code-mode hint about when to use the tool. */
  codeHint?: string;
  /** How an old result of the tool is shortened. */
  clearsTo?: 'symbols';
  /** The shell command it replaces, for the hint on a refused command. */
  replacesCommand?: string;
}

const entry = (effect: Effect, chats: ThreadMode[] = BOTH, subagentRead?: true): Entry => ({ effect, chats, ...(subagentRead ? { subagentRead } : {}) });
const artifact = (): Entry => ({ ...entry('internal'), category: 'artifact' });
const command = (): Entry => ({ ...entry('shell'), category: 'command' });
const edit = (pathArg: string, chats?: ThreadMode[]): Entry => ({ ...entry('workspace-write', chats), category: 'edit', pathArg });

/** The entries of the tools `contrib/` features add, one table per feature. */
const contributed: Record<string, Entry>[] = manifests.map((manifest) =>
  Object.fromEntries(
    Object.entries(manifest.tools ?? {}).map(
      ([name, { effect, chats, subagentRead, category, readsOnly, forResearch, forReview, codeHint, clearsTo, replacesCommand }]) => [
        name,
        {
          ...entry(effect, chats, subagentRead),
          ...(category ? { category } : {}),
          ...(readsOnly ? { readsOnly } : {}),
          ...(forResearch ? { forResearch } : {}),
          ...(forReview ? { forReview } : {}),
          ...(codeHint ? { codeHint } : {}),
          ...(clearsTo ? { clearsTo } : {}),
          ...(replacesCommand ? { replacesCommand } : {})
        }
      ]
    )
  )
);

const entriesOf = (effects: Record<string, Entry['effect']>) => Object.fromEntries(Object.entries(effects).map(([name, effect]) => [name, entry(effect)]));
const setupEntries = entriesOf(SETUP_TOOL_EFFECTS);

/** Every tool the app registers, from the framework's file tools to the features'. */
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
  code_outline: entry('read', CODE, true),
  chat_list: entry('read', BOTH),
  chat_search: entry('read', BOTH),
  chat_read: entry('read', BOTH),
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
  artifact_block: artifact(),
  artifact_comments: artifact(),
  artifact_comment_add: artifact(),
  artifact_comment_reply: artifact(),
  artifact_comment_resolve: artifact(),
  artifact_claim: artifact(),
  artifact_release: artifact(),

  // Files in the workspace
  write_file: edit('file_path'),
  edit_file: edit('file_path'),
  multi_edit: edit('path', CODE),

  // Commands
  credential_access: entry('git-access', BOTH),
  provision_compute: entry('provision', BOTH),
  bash: command(),
  bash_start: command(),
  run_checks: entry('shell', CODE),
  bash_kill: entry('process'),

  // The repository
  propose_instructions: entry('repo-change', CODE),

  // Kept across chats

  ...setupEntries
};

export const TOOLS: Record<string, Entry> = mergeUnique('Tool', CORE, ...contributed);

/** Facts about one call, computed from its arguments and the chat's settings before deciding. */
export interface Context {
  mode: PermissionMode;
  planning: boolean;
  sandboxOn: boolean;
  /** The call asks for the network, and neither the settings nor this chat already allow it. */
  network: boolean;
  /** The call asks to accept connections, which the sandbox does not let it do and nobody has allowed yet. */
  listen?: boolean;
  unsandboxed: boolean;
  /** The file it writes later runs as a command or holds secrets. */
  sensitivePath: boolean;
  /** A `bash` command that only looks at things. */
  readOnly: boolean;
  /** The project's allowlist covers the command. */
  allowlisted: boolean;
  /** The command cannot be undone from a snapshot or sends data to another machine (see `destructiveCommand`). */
  destructive: boolean;
  /** A feature's own approval card waits for the user's answer to this call. */
  awaitsAnswer: boolean;
}

type Cell = Decision | ((context: Context) => Decision);

const askForAnswer: Cell = (context) => (context.awaitsAnswer ? 'ask' : 'allow');

/** What each kind of action does in each permission mode. */
const MATRIX: Record<Effect, Record<PermissionMode, Cell>> = {
  read: { ask: 'allow', edits: 'allow', auto: 'allow' },
  internal: { ask: 'allow', edits: 'allow', auto: 'allow' },
  web: { ask: 'allow', edits: 'allow', auto: 'allow' },
  'ui-read': { ask: 'allow', edits: 'allow', auto: 'allow' },
  'ui-act': { ask: 'allow', edits: 'allow', auto: 'allow' },
  // The card shows in every mode, auto included: it is what stands between a chat and the desktop.
  'ui-access': { ask: askForAnswer, edits: askForAnswer, auto: askForAnswer },
  // Asks until this chat (or the credential itself) was allowed; `awaitsAnswer` carries that for the call.
  'git-access': { ask: askForAnswer, edits: askForAnswer, auto: askForAnswer },
  // Asks when the administrator's policy is `ask`; `awaitsAnswer` carries that for the call.
  provision: { ask: askForAnswer, edits: askForAnswer, auto: askForAnswer },
  'workspace-write': { ask: 'ask', edits: (context) => (context.sensitivePath ? 'ask' : 'allow'), auto: 'allow' },
  'document-write': { ask: 'ask', edits: 'allow', auto: 'allow' },
  shell: {
    ask: (context) => (context.sandboxOn && context.allowlisted && !context.listen && !context.destructive ? 'allow' : 'ask'),
    edits: (context) => (!context.sandboxOn || context.unsandboxed || context.network || context.listen || context.destructive ? 'ask' : 'allow'),
    auto: 'allow'
  },
  process: { ask: 'allow', edits: 'allow', auto: 'allow' },
  'repo-change': { ask: 'ask', edits: 'ask', auto: 'allow' },
  persist: { ask: 'ask', edits: 'ask', auto: 'allow' },
  customize: { ask: 'ask', edits: 'ask', auto: 'allow' },
  install: { ask: 'ask', edits: 'ask', auto: 'ask' },
  external: { ask: 'ask', edits: 'ask', auto: 'allow' },
  spend: { ask: 'ask', edits: 'ask', auto: 'ask' }
};

/** Plan mode comes first. `pass` leaves the call to the permission mode; anything else decides it whatever the mode is. */
type PlanCell = Decision | 'pass' | ((context: Context) => Decision | 'pass');
const PLAN: Partial<Record<Effect, PlanCell>> = {
  'ui-act': 'deny',
  'workspace-write': 'deny',
  'document-write': 'deny',
  // A command that only reads may run, inside the sandbox; the permission mode still decides whether it asks.
  shell: (context) => (context.readOnly && !context.unsandboxed ? 'pass' : 'deny'),
  process: 'deny',
  'repo-change': 'deny',
  customize: 'deny',
  install: 'deny',
  // It only matters to a command, and plan mode does not run those.
  'git-access': 'deny',
  provision: 'deny',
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
        awaitsAnswer: bit(6),
        listen: bit(7)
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
    awaitsAnswer: false
  };

  return [true, false].some((readOnly) => cell({ ...context, readOnly }) === 'ask');
}

/** The tools of this effect, for the lists derived from the table. */
export const toolsWithEffect = (...effects: Effect[]): string[] => Object.keys(TOOLS).filter((tool) => effects.includes(TOOLS[tool].effect));

/** Tools only code chats get. */
export const CODE_ONLY_TOOLS: string[] = Object.keys(TOOLS).filter((tool) => !TOOLS[tool].chats.includes('work'));

/** What a sub-agent that only reads may use. */
export const READ_ONLY_TOOLS: string[] = Object.keys(TOOLS).filter((tool) => TOOLS[tool].subagentRead);

/** The tools of features that only look at the code, which the builder helper may use. */
/** The tools the researcher helper gets, besides reading the user's files. */
export const RESEARCH_TOOLS: string[] = Object.keys(TOOLS).filter((tool) => TOOLS[tool].forResearch);

export const READS_ONLY_TOOLS: string[] = Object.keys(TOOLS).filter((tool) => TOOLS[tool].readsOnly);

/** How an old result of a tool is shortened, when the tool says so. */
export const clearsToOf = (tool: string): 'symbols' | undefined => TOOLS[tool]?.clearsTo;

/** The tools that replace a shell command, by the command's name, for the hint on a refused one. */
export const toolsReplacing = (command: string): string[] => Object.keys(TOOLS).filter((tool) => TOOLS[tool].replacesCommand === command);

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
