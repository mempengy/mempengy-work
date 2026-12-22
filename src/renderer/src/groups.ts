import { STANDALONE_TOOLS, type Block } from '../../shared/transcript';
import { copy } from '../../themes/active';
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

const KINDS: [string, (tool: Tool) => boolean, (count: number) => string][] = [
  ['browse', (tool) => tool.name.startsWith('browser_'), (count) => copy.chat.groups.browser(count)],
  ['run', (tool) => isShellTool(tool.name), (count) => copy.chat.groups.ran(count)],
  ['edit', (tool) => isFileEdit(tool.name), (count) => copy.chat.groups.changed(count)],
  ['read', (tool) => ['read_file', 'ls', 'glob', 'grep'].includes(tool.name), (count) => copy.chat.groups.read(count)],
  ['agent', (tool) => tool.name === 'task', (count) => copy.chat.groups.subagents(count)]
];

/** "Ran for 6s · Ran 2 commands · Changed 1 file · 1 failed" for a finished group. */
export function summarize(items: GroupItem[]): string {
  const parts: string[] = [];
  const thoughts = items.filter((it): it is Thought => it.kind === 'thought');
  const tools = items.filter((it): it is Tool => it.kind === 'tool');
  if (thoughts.length) {
    const secs = Math.round(thoughts.reduce((sum, thought) => sum + (thought.ms ?? 0), 0) / 1000);
    parts.push(secs >= 2 ? copy.chat.groups.ranFor(secs) : copy.chat.groups.ranOnly);
  }

  let left = tools;
  for (const [, test, label] of KINDS) {
    const hit = left.filter(test);
    if (hit.length) {
      parts.push(label(hit.length));
    }

    left = left.filter((tool) => !test(tool));
  }

  if (left.length) {
    parts.push(copy.chat.groups.otherCalls(left.length));
  }

  const failed = tools.filter((tool) => tool.state === 'error').length;
  if (failed) {
    parts.push(copy.chat.groups.failed(failed));
  }

  return parts.join(' · ');
}
