import { tool } from 'langchain'
import { z } from 'zod'
import type { ArtifactStore } from '../artifacts'
import type { CommentStore } from '../comments'
import { buildOutline, fillSection, pendingCount } from '../../shared/outline'
import { flowLinkMarker, parseFlow, serializeFlow } from '../../shared/flow'

const threadOf = (cfg: any): string => {
  const id = cfg?.configurable?.thread_id
  if (!id) throw new Error('No thread for this call.')
  return String(id)
}

/** A tool that fails returns the message to the model, which can then correct itself, instead of aborting the whole run. */
const safe = (f: (a: any, cfg: any) => unknown) => async (a: any, cfg: any): Promise<string> => {
  try {
    return String(await f(a, cfg))
  } catch (e: any) {
    return `Error: ${e?.message ?? e}`
  }
}

const idArg = z.number().optional().describe('Artifact id from artifact_list. Required when the task has more than one artifact.')

const flowNodeArg = z.object({
  id: z.string().describe('Unique node id'),
  label: z.string().describe('Short visible label'),
  type: z.enum(['default', 'input', 'output', 'decision']).optional().describe('Visual role of the node'),
  description: z.string().optional().describe('Optional short subtitle inside the node')
})

const flowEdgeArg = z.object({
  source: z.string().describe('Source node id'),
  target: z.string().describe('Target node id'),
  label: z.string().optional().describe('Optional label on the edge'),
  animated: z.boolean().optional()
})

/** Tools for the task's artifacts: markdown documents (`doc`) and interactive React Flow graphs (`flow`). A task can hold several. */
export function artifactTools(store: ArtifactStore, comments: CommentStore) {
  const titles = (t: string) => new Map(store.list(t).map((d) => [d.id, d.title]))
  return [
    tool(safe(async ({ title, markdown, outline }, cfg) => {
      if (!markdown && !outline?.length) throw new Error('Give either an outline or the full markdown.')
      markdown = markdown ?? buildOutline(title, outline!)
      const t = threadOf(cfg)
      const before = store.list(t).length
      const a = store.create(t, title, markdown)
      const made = store.list(t).length > before
      const left = pendingCount(a.markdown)
      return `${made ? 'Created' : 'Replaced'} artifact #${a.id} "${a.title}" (version ${a.version}).${left ? ` ${left} sections are pending: write them one by one with artifact_section.` : ''}`
    }), {
      name: 'artifact_create',
      description:
        'Create an artifact, the deliverable the user reads and edits beside the chat (a report, brief, plan, summary), in GitHub-flavored Markdown: headings, lists, tables, code blocks, bold. For inline diagrams (flowcharts, sequence, ER, state, class, Gantt), use standard fenced ```mermaid code blocks. For an interactive node-and-edge flow diagram that the user can pan, zoom, and rearrange, call flow_create instead and link it on its own line in a doc with [[flow:<id>|<title>]]. Use artifact_create for substantial written output instead of pasting it in chat. A task can have several artifacts: a new title makes a new one, and a title that already exists for the same kind (doc vs flow) replaces that artifact. Prefer artifact_edit for small changes. For anything longer than a couple of sections, pass an outline instead of markdown: the document appears with every section marked pending, and you then write each section with artifact_section so the user watches it take shape.',
      schema: z.object({
        title: z.string().describe('Short document title'),
        markdown: z.string().optional().describe('The full document in Markdown. Omit when giving an outline.'),
        outline: z.array(z.object({ heading: z.string(), intent: z.string().optional().describe('One line on what the section will cover'), level: z.number().min(2).max(4).optional() })).optional().describe('Section headings to start from; each is created pending.')
      })
    }),
    tool(safe(async ({ artifact_id, heading, markdown }, cfg) => {
      const t = threadOf(cfg)
      const a = store.resolve(t, artifact_id)
      if (!a) throw new Error('There is no artifact yet.')
      const next = store.write(t, a.id, undefined, fillSection(a.markdown, heading, markdown))
      const left = pendingCount(next.markdown)
      return `Wrote "${heading}" in artifact #${next.id} (version ${next.version}). ${left ? `${left} sections still pending.` : 'No sections pending.'}`
    }), {
      name: 'artifact_section',
      description: 'Write the body of one pending section of an artifact, by its heading text. Do not repeat the heading in markdown. Works only on sections still marked pending, so it never overwrites what the user wrote; use artifact_edit for changes to written text. Fill sections top to bottom.',
      schema: z.object({ artifact_id: idArg, heading: z.string().describe('The section heading, as written'), markdown: z.string().describe('The section body in Markdown, without its heading') })
    }),
    tool(safe(async ({ title, direction, nodes, edges }, cfg) => {
      const json = serializeFlow({ direction, nodes, edges })
      const t = threadOf(cfg)
      const before = store.list(t).length
      const a = store.create(t, title, json, 'flow')
      const made = store.list(t).length > before
      return `${made ? 'Created' : 'Replaced'} flow artifact #${a.id} "${a.title}" (version ${a.version}). Link it inside a doc artifact on its own line as: ${flowLinkMarker(a.id, a.title)}`
    }), {
      name: 'flow_create',
      description: 'Create an interactive React Flow diagram artifact (nodes and edges with automatic layout). Users can pan, zoom, and drag nodes to rearrange them. You do not need to supply x/y coordinates. After creating it, you can embed a clickable link card inside any doc artifact by placing [[flow:<id>|<title>]] on its own line.',
      schema: z.object({
        title: z.string().describe('Short diagram title'),
        direction: z.enum(['LR', 'TB', 'RL', 'BT']).optional().describe('Layout direction (default LR)'),
        nodes: z.array(flowNodeArg).min(1),
        edges: z.array(flowEdgeArg).default([])
      })
    }),
    tool(safe(async ({ artifact_id, title, direction, nodes, edges, reset_layout }, cfg) => {
      const t = threadOf(cfg)
      const cur = store.resolve(t, artifact_id)
      if (!cur) throw new Error('There is no flow artifact yet. Call flow_create first.')
      if (cur.kind !== 'flow') throw new Error(`Artifact #${cur.id} "${cur.title}" is a doc, not a flow. Use artifact_edit for docs.`)
      const prevPos = new Map<string, { x?: number; y?: number }>()
      if (!reset_layout) {
        try {
          for (const n of parseFlow(cur.markdown).nodes) prevPos.set(n.id, { x: n.x, y: n.y })
        } catch {
          // ignore malformed prior payload
        }
      }
      const mergedNodes = nodes.map((n: any) => {
        const old = prevPos.get(n.id)
        return old && old.x !== undefined && old.y !== undefined ? { ...n, x: old.x, y: old.y } : n
      })
      const json = serializeFlow({ direction, nodes: mergedNodes, edges })
      const next = store.write(t, cur.id, title, json, 'flow')
      return `Updated flow artifact #${next.id} "${next.title}" (version ${next.version}).`
    }), {
      name: 'flow_update',
      description: 'Update an existing flow artifact. Existing node positions are kept for nodes with matching ids unless reset_layout is true.',
      schema: z.object({
        artifact_id: idArg,
        title: z.string().optional(),
        direction: z.enum(['LR', 'TB', 'RL', 'BT']).optional(),
        nodes: z.array(flowNodeArg).min(1),
        edges: z.array(flowEdgeArg).default([]),
        reset_layout: z.boolean().optional().describe('Set true to recompute automatic layout for all nodes')
      })
    }),
    tool(safe(async (_i, cfg) => {
      const l = store.list(threadOf(cfg))
      return l.length ? l.map((d) => `#${d.id} [${d.kind}] "${d.title}" (version ${d.version})`).join('\n') : 'There are no artifacts yet.'
    }), {
      name: 'artifact_list',
      description: 'List this task\'s artifacts with their ids, kinds (doc or flow), and titles.',
      schema: z.object({})
    }),
    tool(safe(async ({ artifact_id }, cfg) => {
      const t = threadOf(cfg)
      const a = store.resolve(t, artifact_id)
      if (!a) return 'There is no artifact yet.'
      return `# artifact #${a.id} "${a.title}" (version ${a.version})\n\n${a.markdown}`
    }), {
      name: 'artifact_read',
      description: 'Read an artifact, including any edits the user made. Do this before editing it.',
      schema: z.object({ artifact_id: idArg })
    }),
    tool(safe(async ({ artifact_id, old_text, new_text }, cfg) => {
      const a = store.edit(threadOf(cfg), artifact_id, old_text, new_text)
      return `Artifact #${a.id} updated to version ${a.version}.`
    }), {
      name: 'artifact_edit',
      description: 'Replace one exact piece of an artifact\'s text with new text. old_text must appear exactly once; include surrounding text if needed. To append, replace the last line with itself plus the new content.',
      schema: z.object({ artifact_id: idArg, old_text: z.string(), new_text: z.string() })
    }),
    tool(safe(async (_i, cfg) => {
      const t = threadOf(cfg)
      return comments.describeOpen(t, titles(t))
    }), {
      name: 'artifact_comments',
      description: 'List the open comment threads on all of this task\'s artifacts: thread id, which artifact, the quoted text each is about, and the conversation. Check this when the user mentions a comment.',
      schema: z.object({})
    }),
    tool(safe(async ({ id, text }, cfg) => {
      comments.reply(threadOf(cfg), id, text, 'agent')
      return `Replied on comment #${id}.`
    }), {
      name: 'artifact_comment_reply',
      description: 'Reply in a comment thread, for example to explain what you changed or to answer a question.',
      schema: z.object({ id: z.number().describe('Thread id from artifact_comments'), text: z.string() })
    }),
    tool(safe(async ({ id }, cfg) => {
      comments.resolve(threadOf(cfg), id, true)
      return `Resolved comment #${id}.`
    }), {
      name: 'artifact_comment_resolve',
      description: 'Mark a comment thread resolved once you have addressed it. Reply first if the user needs to know what you did.',
      schema: z.object({ id: z.number() })
    }),
    tool(safe(async ({ artifact_id, quote, text }, cfg) => {
      const t = threadOf(cfg)
      const a = store.resolve(t, artifact_id)
      if (!a) return 'There is no artifact to comment on. Create one first.'
      const c = comments.add(t, a.id, quote, text, 'agent')
      return `Added comment #${c.id} on artifact #${a.id}.`
    }), {
      name: 'artifact_comment_add',
      description: 'Leave a comment on a passage of an artifact, for review feedback or a question for the user. quote is the exact passage as it appears in the text.',
      schema: z.object({ artifact_id: idArg, quote: z.string(), text: z.string() })
    })
  ]
}
