import { STANDALONE_TOOLS, type Block } from '../../shared/transcript'

type Tool = Extract<Block, { kind: 'tool' }>
type Thought = Extract<Block, { kind: 'thought' }>
export type GroupItem = Tool | Thought
export type Item =
  | { kind: 'block'; b: Block }
  | { kind: 'group'; id: number; items: GroupItem[] }
  /** A huddle that has ended: its start and end markers and everything between them, folded into one row. */
  | { kind: 'huddle'; id: number; huddleId: string; items: Item[]; messages: number }

/** Thoughts and tool calls (except `artifact_create` and sub-agent `task` delegations) fold together. */
export const isGroupable = (b: Block): b is GroupItem => b.kind === 'thought' || (b.kind === 'tool' && !STANDALONE_TOOLS.has(b.name))

/** Whether a thought or tool block is currently in progress. */
export const isItemLive = (it: GroupItem): boolean => (it.kind === 'tool' ? it.state === 'running' || it.state === 'waiting' : it.streaming)

/** The item whose status should appear in an active ActivityGroup's peek text: the newest live item, or else the latest item. */
export function activityPeekItem(items: GroupItem[]): GroupItem | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    if (isItemLive(items[i])) return items[i]
  }
  return items[items.length - 1]
}

/** Approved approval cards render nothing, so they must not split an uninterrupted run. */
const isTransparent = (b: Block) => b.kind === 'approval' && b.status === 'approved'

/**
 * Fold each run of two or more consecutive thoughts and/or tool calls into one group. Text, plans,
 * non-approved approvals, `artifact_create`, and delegations end a group. A single block stays a plain row.
 */
/**
 * Folds each ended huddle into one item. A huddle with no end marker yet (still running), or with a user message inside it, stays unfolded.
 */
export function foldHuddles(items: Item[]): Item[] {
  const out: Item[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.kind !== 'block' || it.b.kind !== 'huddle_marker' || it.b.at !== 'start') {
      out.push(it)
      continue
    }
    const huddleId = it.b.huddleId
    const end = items.findIndex((x, j) => j > i && x.kind === 'block' && x.b.kind === 'huddle_marker' && x.b.at === 'end' && x.b.huddleId === huddleId)
    const span = end < 0 ? [] : items.slice(i + 1, end)
    if (end < 0 || span.some((x) => x.kind === 'block' && x.b.kind === 'user')) {
      out.push(it)
      continue
    }
    const messages = span.filter((x) => x.kind === 'block' && x.b.kind === 'huddle_post').length
    out.push({ kind: 'huddle', id: it.b.id, huddleId, items: foldHuddles(span), messages })
    i = end
  }
  return out
}

export function groupBlocks(blocks: Block[]): Item[] {
  const out: Item[] = []
  let run: GroupItem[] = []
  const flush = () => {
    if (run.length === 1) out.push({ kind: 'block', b: run[0] })
    else if (run.length > 1) out.push({ kind: 'group', id: run[0].id, items: run })
    run = []
  }
  for (const b of blocks) {
    if (isTransparent(b)) continue
    if (isGroupable(b)) run.push(b)
    else {
      flush()
      out.push({ kind: 'block', b })
    }
  }
  flush()
  return out
}

const KINDS: [string, (t: Tool) => boolean, (n: number) => string][] = [
  ['browse', (t) => t.name.startsWith('browser_'), (n) => `Used the browser ${n}×`],
  ['run', (t) => t.name === 'execute' || t.name === 'bash' || t.name === 'bash_start', (n) => `Ran ${n} command${n > 1 ? 's' : ''}`],
  ['edit', (t) => ['write_file', 'edit_file', 'delete'].includes(t.name), (n) => `Changed ${n} file${n > 1 ? 's' : ''}`],
  ['read', (t) => ['read_file', 'ls', 'glob', 'grep'].includes(t.name), (n) => `Read ${n} file${n > 1 ? 's' : ''}`],
  ['agent', (t) => t.name === 'task', (n) => `${n} subagent${n > 1 ? 's' : ''}`]
]

/** "Thought for 6s · Ran 2 commands · Changed 1 file · 1 failed" for a finished group. */
export function summarize(items: GroupItem[]): string {
  const parts: string[] = []
  const thoughts = items.filter((it): it is Thought => it.kind === 'thought')
  const tools = items.filter((it): it is Tool => it.kind === 'tool')
  if (thoughts.length) {
    const secs = Math.round(thoughts.reduce((sum, t) => sum + (t.ms ?? 0), 0) / 1000)
    parts.push(secs >= 2 ? `Thought for ${secs}s` : 'Thought')
  }
  let left = tools
  for (const [, test, label] of KINDS) {
    const hit = left.filter(test)
    if (hit.length) parts.push(label(hit.length))
    left = left.filter((t) => !test(t))
  }
  if (left.length) parts.push(`${left.length} other call${left.length > 1 ? 's' : ''}`)
  const failed = tools.filter((t) => t.state === 'error').length
  if (failed) parts.push(`${failed} failed`)
  return parts.join(' · ')
}
