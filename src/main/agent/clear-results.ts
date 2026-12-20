import { ToolMessage } from 'langchain'
import { textOf } from './messages'

/**
 * Old tool results are the cheapest thing to drop from a long run: a file read twenty steps ago, a search that found what it was
 * looking for, a test run that has since been fixed. The agent can run any of them again; keeping them all only fills the window
 * and, studies of agent traces find, makes the model worse at using the rest. Summarizing with a model is the last resort: this goes first.
 *
 * It works on the copy of the history sent to the model. Nothing is removed from the saved chat, and every message stays in its
 * place (only its text becomes a short note), so the summarizer's positions still line up.
 */

/** Tools whose output can be had again by calling them. Anything else (reports from helpers, answers to questions, plans) stays. */
const RE_READABLE = new Set(['read_file', 'ls', 'glob', 'grep', 'search', 'find_files', 'symbols', 'definition', 'references', 'git_status', 'git_diff', 'git_log', 'git_show', 'git_blame', 'bash', 'bash_output', 'bash_status', 'run_checks', 'web_fetch', 'web_search', 'read_document', 'office_read', 'office_outline', 'office_find', 'browser_snapshot', 'browser_extract_text', 'artifact_read'])

/** Start clearing once the history is this share of the window. Summarizing starts at 75%. */
export const CLEAR_AT = 0.45
/** The newest tool results are always kept whole. */
export const KEEP_RECENT = 10
/** The cut-off moves in steps of this many results, so the part of the history that changes stays the same for several calls (the model's prompt cache survives). */
export const STEP = 6
/** Results shorter than this are not worth a note. */
export const MIN_CHARS = 600

export const clearedNote = (name: string, chars: number) => `[Earlier ${name} result cleared to save space (${chars.toLocaleString('en-US')} characters). Call ${name} again if you still need it.]`

/** The messages with the older re-readable tool results replaced by notes. Returns the same array when there is nothing to clear. Pure. */
export function clearOldResults<M extends { content?: unknown; name?: string; status?: string; tool_call_id?: string; id?: string; _getType?: () => string }>(messages: M[]): M[] {
  const tools: number[] = []
  messages.forEach((m, i) => {
    if (m?._getType?.() === 'tool') tools.push(i)
  })
  const cut = Math.floor((tools.length - KEEP_RECENT) / STEP) * STEP
  if (cut <= 0) return messages
  let changed = false
  const out = messages.slice()
  for (const i of tools.slice(0, cut)) {
    const m = out[i]
    const name = String(m.name ?? '')
    if (!RE_READABLE.has(name)) continue
    const text = textOf(m.content)
    if (text.length < MIN_CHARS || text.startsWith('[Earlier ')) continue
    out[i] = new ToolMessage({ content: clearedNote(name, text.length), tool_call_id: String(m.tool_call_id ?? ''), name, status: m.status === 'error' ? 'error' : 'success', ...(m.id ? { id: m.id } : {}) }) as unknown as M
    changed = true
  }
  return changed ? out : messages
}
