import type { Block } from '../../shared/transcript'

type Tool = Extract<Block, { kind: 'tool' }>
export type Item = { kind: 'block'; b: Block } | { kind: 'group'; id: number; tools: Tool[] }

/** Artifact calls are deliverables, and a delegation opens its own trace, so each stays on its own row. */
const standalone = (b: Block) => b.kind !== 'tool' || b.name.startsWith('artifact_') || b.name === 'task'

/**
 * Fold each run of two or more consecutive tool calls into one group. Text, plans, approvals and artifact
 * calls end a group. A single tool call stays a plain row.
 */
export function groupBlocks(blocks: Block[]): Item[] {
  const out: Item[] = []
  let run: Tool[] = []
  const flush = () => {
    if (run.length === 1) out.push({ kind: 'block', b: run[0] })
    else if (run.length > 1) out.push({ kind: 'group', id: run[0].id, tools: run })
    run = []
  }
  for (const b of blocks) {
    if (standalone(b)) {
      flush()
      out.push({ kind: 'block', b })
    } else run.push(b as Tool)
  }
  flush()
  return out
}

const KINDS: [string, (t: Tool) => boolean, (n: number) => string][] = [
  ['browse', (t) => t.name.startsWith('browser_'), (n) => `Used the browser ${n}×`],
  ['run', (t) => t.name === 'execute' || t.name === 'bash', (n) => `Ran ${n} command${n > 1 ? 's' : ''}`],
  ['edit', (t) => ['write_file', 'edit_file', 'delete'].includes(t.name), (n) => `Changed ${n} file${n > 1 ? 's' : ''}`],
  ['read', (t) => ['read_file', 'ls', 'glob', 'grep'].includes(t.name), (n) => `Read ${n} file${n > 1 ? 's' : ''}`],
  ['agent', (t) => t.name === 'task', (n) => `${n} subagent${n > 1 ? 's' : ''}`]
]

/** "Ran 2 commands · Changed 1 file · 1 failed" for a finished group. */
export function summarize(tools: Tool[]): string {
  const parts: string[] = []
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
