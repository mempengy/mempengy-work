/**
 * What a `contrib/<feature>` says about itself to both processes: the tools it adds (policy and loop limits together) and the
 * contract of its IPC channels. Only types and tiny helpers live here, so the core's tables can import it without a cycle.
 */
import type { ThreadMode } from './events';
import type { Limits } from './limits';
import type { Effect } from './policy';
import type { HostCapability } from './places';

export interface ToolGroup {
  /** What the group is for, as the agent reads it. */
  summary: string;
  tools: string[];
  /** How to use the group, given to the agent when it loads it. Kept out of the system prompt so a chat that never needs the group never pays for it. */
  guide?: string;
  /** A call of one of these tools switches the group on, which saves the model a step. Each tool still checks that the chat may use it. */
  loadedBy?: string[];
  /** Only offered where the app has its tools, so it is left out of the standard list of groups. */
  optional?: true;
}

export interface ContribTool {
  effect: Effect;
  /** Chat types that get the tool; both when left out. */
  chats?: ThreadMode[];
  /** The tool works on the chat's artifacts: the window looks again at them once it has run. */
  category?: 'artifact';
  /** The result holds a view of a window or a page: older views leave what the model is sent, and a small copy goes to the chat beside the call. */
  shows?: 'window' | 'page';
  /** The tool is only offered to a model that can see images. */
  needsVision?: true;
  /** Sub-agents that only read may use it. */
  subagentRead?: true;
  /** The researcher helper gets it: the tools that search and read sources outside the project. */
  forResearch?: true;
  /** The tool looks at the project's code or history without changing anything: the builder helper may use it, like the core's own readers. */
  readsOnly?: true;
  /** A line for the reviewer helper's prompt, which adds it for every tool that has one: how this tool reads the change under review. */
  forReview?: string;
  /** A short Code-mode hint about when to use the tool. */
  codeHint?: string;
  /** What the tool replaces in the shell, by command name (`git`): a read-only shell that refuses that command points to the tools that name it, and a tool that is `readsOnly` is the one it points to. */
  replacesCommand?: string;
  /** How an old result is shortened when the history is cleared: by the kind of answer it holds, one of the few shapes the core knows. */
  clearsTo?: 'symbols';
  /** The tool changes an artifact that already exists (not one that makes a new artifact), so a comment the user asked about counts as answered by it. */
  editsArtifact?: true;
  /** The tool shows something in the chat itself: it returns `{ chatView: { feature, payload } }` as its artifact, and the feature draws the block (`chatViews`), so the call keeps no row of its own. */
  chatView?: true;
  /** The window draws a component for it (`toolViews`), so its call keeps a row of its own instead of folding into a group. */
  view?: true;
  limits: Limits;
}

/**
 * What a feature may do beyond the rest, which the core would otherwise keep to itself. A feature that wants one declares it in its
 * manifest. Without it, what the feature gives for the capability is ignored. Any feature may declare any of them; a place to ask the
 * user's approval when a feature is installed from outside the repository can be added where the manifest is read.
 */
export const CAPABILITIES = [
  /** Sign documents and comments as the agents it runs, name them in documents, and keep their names from the user's persona. */
  'participants',
  /** Hold claims on the parts of documents, enforced on every agent write. */
  'claims',
  /** Change the chat's agent: its prompt, its rules, what it may see. */
  'agent-extension',
  /** Give run hooks that decide more than the restricted ones (a role, who takes a message). */
  'full-hooks',
  /** Start and stop runs, read and write the transcripts and the stores of documents and comments. */
  'runs',
  /** Read the app's database and stores directly, until the feature keeps all it needs in its own. */
  'core-stores'
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** What the core does differently for a chat of a kind a feature made. A trait left out is off. */
export interface ThreadKindTraits {
  /** The chat is the feature's own working chat: left out of the user's chats, and of what counts as the user's. */
  isInternal?: true;
  /** Until the chat chooses a sandbox setting of its own, it follows the one of the chat it was started from. */
  inheritsSandbox?: true;
  /** The chat works alone, with no one talking to it: it may not change the app's settings, use the computer, or look at other chats. */
  worksAlone?: true;
}

/** Execution environment a feature supports. Defaults to both when omitted. */
export type RuntimeEnv = 'desktop' | 'headless';

export interface FeatureManifest {
  /** Lower case, the folder's name. Tool names, tool groups, channels and tab kinds are all prefixed with it. */
  id: string;
  /** Host ownership information travels with the feature that defines it. */
  ipc?: ContractRouting;
  /** Scope identifiers in feature-owned chat events and transcript blocks from a cloud. */
  scopeChatBody?: (name: string, body: Record<string, unknown>, scope: (id: string) => string) => Record<string, unknown>;
  /** True when the feature depends on Electron windows or OS desktop integration and is skipped in headless CLI runs. */
  requiresWindow?: true;
  /** True when the feature can run a headless container proxy backed by a connected Desktop client over ClientBridge. */
  clientBridge?: true;
  /** True when its tools open the project's files on the app's own machine. They are refused for a project whose files are on another computer. */
  needsFilesHere?: true;
  /** Execution environments where this feature can run. Defaults to ['desktop', 'headless']. */
  environments?: readonly RuntimeEnv[];
  /** Capability flags advertised to clients (e.g. 'nativeBrowser', 'livestreamBrowser', 'computer'). */
  hostCapabilities?: readonly HostCapability[];
  /** What its tools and groups are named after, when that is not its id (`show` for `visuals`: `show_frame`). */
  toolPrefix?: string;
  /** What it may do beyond the rest. See `CAPABILITIES`. */
  capabilities?: readonly Capability[];
  /** The kinds of artifact it adds. Name them in `FeatureArtifactKinds` too, so the compiler knows them. */
  artifactKinds?: readonly string[];
  /** The kinds of chat it makes (`threads.setKind`), by name, and what the core does differently for each. The core itself knows `chat`, `side` and `agent`. */
  threadKinds?: Record<string, ThreadKindTraits>;
  tools?: Record<string, ContribTool>;
  /** Tools held back until the agent asks for them with `use_tools`. Every chat type starts without them. */
  toolGroups?: Record<string, Omit<ToolGroup, 'optional'>>;
}

/** Joins tables that must not share a name: a second definition would silently replace the first, so it throws instead. */
export function mergeUnique<Entry>(what: string, ...tables: Record<string, Entry>[]): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  for (const [name, value] of tables.flatMap((table) => Object.entries(table))) {
    if (Object.hasOwn(out, name)) {
      throw new Error(`${what} "${name}" is defined twice.`);
    }

    out[name] = value;
  }

  return out;
}

/** Who answers a window's call on a server whose users have containers (docs/container-contract.md, "Events and window calls"). */
export type Placement =
  /** The control plane, from its data or stored secrets. */
  | 'control'
  /** The container if one is running, else the control plane from its data. Never starts one. */
  | 'live'
  /** The container. Starts one. */
  | 'container'
  /**
   * First a data part in the control plane, then a working part in the container with what the first gives it. The first part may finish
   * the call alone when no container runs (`ipc/split.ts`).
   */
  | 'split'
  /** Nobody on a server: Desktop's own. */
  | 'desktop';

type ScopeId = (id: string) => string;
type ScopeValue<Value> = (value: Value, scope: ScopeId) => Value;

export interface ContractOptions<Api, Events> {
  /** Who answers each method: every one is listed, or the contract does not build. */
  placement: Record<keyof Api & string, Placement>;
  /** Positions of host-owned IDs in a method's arguments. */
  scoped?: Partial<Record<keyof Api & string, readonly number[]>>;
  /**
   * Positions of chat IDs in a method's arguments. On a Hub the host refuses a call that names a chat the caller does not own, before the
   * handler runs. A method that takes a chat ID and is not listed here is a failing test (`tenancy-contracts`), so none is left unchecked.
   */
  chats?: Partial<Record<keyof Api & string, readonly number[]>>;
  /** Methods that can make the host use a model, so a person's lent key travels with the call (`ChannelRouting.usesModel`). */
  usesModel?: readonly (keyof Api & string)[];
  results?: { [Method in keyof Api]?: Api[Method] extends (...args: never[]) => infer Result ? ScopeValue<Awaited<Result>> : never };
  events?: { [Name in keyof Events]?: ScopeValue<Events[Name]> };
}

/** The runtime dispatch table erases payload types only after the feature checks its own transforms. */
export interface ContractRouting {
  id: string;
  placement: Readonly<Partial<Record<string, Placement>>>;
  scoped?: Readonly<Partial<Record<string, readonly number[]>>>;
  chats?: Readonly<Partial<Record<string, readonly number[]>>>;
  usesModel?: readonly string[];
  results?: Readonly<Partial<Record<string, ScopeValue<unknown>>>>;
  events?: Readonly<Partial<Record<string, ScopeValue<unknown>>>>;
}

export interface Contract<Api, Events = Record<never, never>> extends ContractRouting {
  /** Never set: it only carries the types. */
  types?: [Api, Events];
}

export const defineContract = <Api, Events = Record<never, never>>(id: string, options: ContractOptions<Api, Events>): Contract<Api, Events> =>
  ({ id, ...options }) as Contract<Api, Events>;

export type ContribChannel = `contrib:${string}`;
export const channelOf = (feature: string, method: string): ContribChannel => `contrib:${feature}:${method}`;

/** The one push channel every feature's events travel on. */
export const CONTRIB_EVENT = 'contrib:event';
export interface ContribEvent {
  feature: string;
  name: string;
  payload: unknown;
}
