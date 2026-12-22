/**
 * What a `contrib/<feature>` says about itself to both processes: the tools it adds (policy and loop limits together) and the
 * contract of its IPC channels. Only types and tiny helpers live here, so the core's tables can import it without a cycle.
 */
import type { ThreadMode } from './events';
import type { Limits } from './limits';
import type { Effect } from './policy';

export interface ToolGroup {
  /** What the group is for, as the agent reads it. */
  summary: string;
  tools: string[];
  /** How to use the group, given to the agent when it loads it. Kept out of the system prompt so a chat that never needs the group never pays for it. */
  guide?: string;
  /** Only offered where the app has its tools, so it is left out of the standard list of groups. */
  optional?: true;
}

export interface ContribTool {
  effect: Effect;
  /** Chat types that get the tool; both when left out. */
  chats?: ThreadMode[];
  /** Sub-agents that only read may use it. */
  subagentRead?: true;
  /** The window draws a component for it (`toolViews`), so its call keeps a row of its own instead of folding into a group. */
  view?: true;
  limits: Limits;
}

export interface FeatureManifest {
  /** Lower case, the folder's name. Tool names, tool groups, channels and tab kinds are all prefixed with it. */
  id: string;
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

/** The typed shape of a feature's channels: `Api` is what the window calls, `Events` what the main process pushes. */
export interface Contract<Api, Events = Record<never, never>> {
  id: string;
  /** Never set: it only carries the types. */
  types?: [Api, Events];
}

export const defineContract = <Api, Events = Record<never, never>>(id: string): Contract<Api, Events> => ({ id });

export type ContribChannel = `contrib:${string}`;
export const channelOf = (feature: string, method: string): ContribChannel => `contrib:${feature}:${method}`;

/** The one push channel every feature's events travel on. */
export const CONTRIB_EVENT = 'contrib:event';
export interface ContribEvent {
  feature: string;
  name: string;
  payload: unknown;
}
