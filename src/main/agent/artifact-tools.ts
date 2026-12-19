import { tool } from 'langchain'
import { z } from 'zod'
import type { ArtifactStore } from '../artifacts'
import type { CommentStore } from '../comments'
import { buildOutline, fillSection, pendingCount } from '../../shared/outline'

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

/** Tools for the task's artifacts: markdown documents shown beside the chat in a block editor. A task can hold several. */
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
        'Create an artifact, the deliverable the user reads and edits beside the chat (a report, brief, plan, summary), in GitHub-flavored Markdown: headings, lists, tables, code blocks, bold. Use it for substantial written output instead of pasting it in chat. A task can have several artifacts: a new title makes a new one, and a title that already exists replaces that artifact entirely. Prefer artifact_edit for small changes. For anything longer than a couple of sections, pass an outline instead of markdown: the document appears with every section marked pending, and you then write each section with artifact_section so the user watches it take shape.',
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
    tool(safe(async (_i, cfg) => {
      const l = store.list(threadOf(cfg))
      return l.length ? l.map((d) => `#${d.id} "${d.title}" (version ${d.version})`).join('\n') : 'There are no artifacts yet.'
    }), {
      name: 'artifact_list',
      description: 'List this task\'s artifacts with their ids and titles.',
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
