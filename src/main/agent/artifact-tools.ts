import { tool } from 'langchain'
import { z } from 'zod'
import type { ArtifactStore } from '../artifacts'
import type { CommentStore } from '../comments'

const threadOf = (cfg: any): string => {
  const id = cfg?.configurable?.thread_id
  if (!id) throw new Error('No thread for this call.')
  return String(id)
}

/** Tools for the thread's artifact: a markdown document shown beside the chat in a block editor. */
export function artifactTools(store: ArtifactStore, comments: CommentStore) {
  return [
    tool(async ({ title, markdown }, cfg) => {
      const a = store.write(threadOf(cfg), title, markdown)
      return `Artifact "${a.title}" saved as version ${a.version}.`
    }, {
      name: 'artifact_create',
      description:
        'Create the artifact for this task, or replace it entirely. The artifact is the deliverable the user reads and edits beside the chat (a report, brief, plan, summary). Write it in GitHub-flavored Markdown: headings, lists, tables, code blocks, bold. Use it for substantial written output instead of pasting it in chat. Prefer artifact_edit for small changes.',
      schema: z.object({ title: z.string().describe('Short document title'), markdown: z.string().describe('The full document in Markdown') })
    }),
    tool(async (_i, cfg) => {
      const a = store.get(threadOf(cfg))
      return a ? `# ${a.title} (version ${a.version})\n\n${a.markdown}` : 'There is no artifact yet.'
    }, {
      name: 'artifact_read',
      description: 'Read the current artifact, including any edits the user made. Do this before editing it.',
      schema: z.object({})
    }),
    tool(async ({ old_text, new_text }, cfg) => {
      const a = store.edit(threadOf(cfg), old_text, new_text)
      return `Artifact updated to version ${a.version}.`
    }, {
      name: 'artifact_edit',
      description: 'Replace one exact piece of the artifact text with new text. old_text must appear exactly once; include surrounding text if needed. To append, replace the last line with itself plus the new content.',
      schema: z.object({ old_text: z.string(), new_text: z.string() })
    }),
    tool(async (_i, cfg) => comments.describeOpen(threadOf(cfg)), {
      name: 'artifact_comments',
      description: 'List the open comment threads on the artifact: id, the quoted text each is about, and the conversation. Check this when the user mentions a comment.',
      schema: z.object({})
    }),
    tool(async ({ id, text }, cfg) => {
      comments.reply(threadOf(cfg), id, text, 'agent')
      return `Replied on comment #${id}.`
    }, {
      name: 'artifact_comment_reply',
      description: 'Reply in a comment thread, for example to explain what you changed or to answer a question.',
      schema: z.object({ id: z.number().describe('Thread id from artifact_comments'), text: z.string() })
    }),
    tool(async ({ id }, cfg) => {
      comments.resolve(threadOf(cfg), id, true)
      return `Resolved comment #${id}.`
    }, {
      name: 'artifact_comment_resolve',
      description: 'Mark a comment thread resolved once you have addressed it. Reply first if the user needs to know what you did.',
      schema: z.object({ id: z.number() })
    }),
    tool(async ({ quote, text }, cfg) => {
      const c = comments.add(threadOf(cfg), quote, text, 'agent')
      return `Added comment #${c.id}.`
    }, {
      name: 'artifact_comment_add',
      description: 'Leave a comment on a passage of the artifact, for review feedback or a question for the user. quote is the exact passage as it appears in the text.',
      schema: z.object({ quote: z.string(), text: z.string() })
    })
  ]
}
