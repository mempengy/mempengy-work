import { STANDALONE_TOOLS, type Block } from '@mempengy/shared/transcript';
import { copy } from '@mempengy/themes/active';
import { chatSlots } from './chat-slots';
import { featureToolWords } from './contrib-host/registry';
import { duration } from './lib/format';
import { isFileEdit, isShellTool } from './tool-kinds';

type Tool = Extract<Block, { kind: 'tool' }>;
type Thought = Extract<Block, { kind: 'thought' }>;

export type GroupItem = Tool | Thought;
export type Item = { kind: 'block'; b: Block } | { kind: 'group'; id: number; items: GroupItem[] };

/** Thoughts and tool calls (except `artifact_create` and sub-agent `task` delegations) fold together. */
export const isGroupable = (block: Block): block is GroupItem => block.kind === 'thought' || (block.kind === 'tool' && !STANDALONE_TOOLS.has(block.name));

/** Whether a thought or tool block is currently in progress. */
export const isItemLive = (it: GroupItem): boolean => (it.kind === 'tool' ? it.state === 'running' || it.state === 'waiting' : it.streaming);

/** The item whose status should appear in an active ActivityGroup's peek text: the newest live item, or else the latest item. */
export function activityPeekItem(items: GroupItem[]): GroupItem | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    if (isItemLive(items[i])) {
      return items[i];
    }
  }

  return items[items.length - 1];
}

/** Approved approval cards render nothing, so they must not split an uninterrupted run. */
const isTransparent = (block: Block) => block.kind === 'approval' && block.status === 'approved';

/**
 * Fold each run of two or more consecutive thoughts and/or tool calls into one group. Text, plans,
 * non-approved approvals, `artifact_create`, and delegations end a group. A single block stays a plain row.
 */
export function groupBlocks(blocks: Block[]): Item[] {
  const out: Item[] = [];
  let run: GroupItem[] = [];
  const flush = () => {
    if (run.length === 1) {
      out.push({ kind: 'block', b: run[0] });
    } else if (run.length > 1) {
      out.push({ kind: 'group', id: run[0].id, items: run });
    }

    run = [];
  };

  for (const block of blocks) {
    if (isTransparent(block)) {
      continue;
    }

    if (isGroupable(block)) {
      run.push(block);
    } else {
      flush();
      out.push({ kind: 'block', b: block });
    }
  }

  flush();

  return out;
}

const isCutShort = (tool: Tool) => tool.state === 'error' || tool.state === 'stopped';

/** Different files or folders among the calls. A call that names none counts as one. */
function countPaths(tools: Tool[]): number {
  return new Set(tools.map((tool) => tool.args.file_path ?? tool.args.path ?? tool.callId)).size;
}

interface Kind {
  test: (tool: Tool) => boolean;
  label: (count: number) => string;
  /** What to count, when it is not the calls. */
  count?: (tools: Tool[]) => number;
  /** A failed call still did this: a command that fails was run. */
  includesFailed?: boolean;
}

const isOneOf =
  (...names: string[]) =>
  (tool: Tool) =>
    names.includes(tool.name);

const KINDS: Kind[] = [
  { test: (tool) => isShellTool(tool.name), label: copy.chat.groups.ran, includesFailed: true },
  { test: (tool) => isFileEdit(tool.name), label: copy.chat.groups.changed, count: countPaths },
  { test: isOneOf('read_file', 'read_document'), label: copy.chat.groups.read, count: countPaths },
  { test: isOneOf('grep', 'glob', 'search', 'find_files', 'ast_search', 'code_outline'), label: copy.chat.groups.searched },
  { test: isOneOf('ls'), label: copy.chat.groups.listed, count: countPaths }
];

/** The kinds of the core, then those the features name. */
const kindsNow = (): Kind[] => [
  ...KINDS,
  ...(chatSlots.toolGroups ?? []).map(({ tools = [], prefix, label, includesFailed }) => ({
    test: prefix ? (tool: Tool) => tool.name.startsWith(prefix) : isOneOf(...tools),
    label,
    includesFailed
  }))
];

/** What the calls of no kind did: the words of a lone call when it has some, else how many there were. */
function describeOthers(tools: Tool[]): string {
  const name = tools[0].name;
  const words =
    (copy.chat.tools as Record<string, { done: string } | undefined>)[name]?.done ?? chatSlots.toolWords?.[name]?.[0] ?? featureToolWords(name)?.[0];

  return tools.length === 1 && words && !words.includes('{x}') ? words : copy.chat.groups.otherCalls(tools.length);
}

const waitedMs = ({ wait, endedAt }: Tool) => (wait ? Math.max(0, (wait.to ?? endedAt ?? wait.from) - wait.from) : 0);

/** How long a finished call worked, without the time it waited for approval. Undefined when that is not known. */
export function toolMs(tool: Tool): number | undefined {
  return tool.startedAt !== undefined && tool.endedAt !== undefined ? Math.max(0, tool.endedAt - tool.startedAt - waitedMs(tool)) : undefined;
}

/** From the first step's start to the last one's end, without the time spent waiting for the user. */
export function groupMs(items: GroupItem[]): number {
  const starts = items.flatMap((item) => item.startedAt ?? []);
  if (!starts.length) {
    return 0;
  }

  const ends = items.map((item) => (item.kind === 'tool' ? (item.endedAt ?? item.startedAt ?? 0) : item.startedAt + (item.ms ?? 0)));
  // Calls that asked together waited together, so one wait is counted once.
  const waits = new Map(items.flatMap((item) => (item.kind === 'tool' && item.wait ? [[item.wait.from, waitedMs(item)] as const] : [])));
  const waited = [...waits.values()].reduce((sum, ms) => sum + ms, 0);

  return Math.max(0, Math.max(...ends) - Math.min(...starts) - waited);
}

const SHORTEST_TIME_MS = 1500;

function describeTime(items: GroupItem[]): string | undefined {
  const ms = groupMs(items);
  const isAllThought = items.every((item) => item.kind === 'thought');
  if (ms < SHORTEST_TIME_MS) {
    return isAllThought ? copy.chat.thought.done : undefined;
  }

  return isAllThought ? copy.chat.thought.duration(duration(ms)) : copy.chat.groups.ranFor(duration(ms));
}

/** "Ran for 1m 6s · Ran 2 commands · Changed 1 file · 1 failed" for a finished group. */
export function summarize(items: GroupItem[]): string {
  const tools = items.filter((item): item is Tool => item.kind === 'tool');
  const counted = kindsNow().map(({ test, label, count = (calls: Tool[]) => calls.length, includesFailed }) => {
    const calls = tools.filter((tool) => test(tool) && (includesFailed || !isCutShort(tool)));

    return calls.length ? label(count(calls)) : undefined;
  });
  const others = tools.filter((tool) => !isCutShort(tool) && !kindsNow().some((kind) => kind.test(tool)));
  const failed = tools.filter((tool) => tool.state === 'error').length;
  const stopped = tools.filter((tool) => tool.state === 'stopped').length;

  return [
    describeTime(items),
    ...counted,
    others.length ? describeOthers(others) : undefined,
    failed ? copy.chat.groups.failed(failed) : undefined,
    stopped ? copy.chat.groups.stopped(stopped) : undefined
  ]
    .filter(Boolean)
    .join(' · ');
}
