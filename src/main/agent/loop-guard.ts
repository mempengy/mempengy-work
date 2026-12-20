import { createHash, randomUUID } from 'node:crypto'
import { createMiddleware, ToolMessage } from 'langchain'
import { textOf } from './messages'

/**
 * A model that is stuck repeats itself: the same edit that cannot match, the same command with the same error, the same file read
 * again. Each try costs a model call with a full window. This watches for the exact same call giving the exact same result, with
 * nothing changed in between, and first says so in the result, then refuses to run it again.
 */

/** Calls that are meant to be repeated (polling, plan updates) or that change what the next call would give. */
const REPEATABLE = new Set(['bash_output', 'bash_status', 'worker_status', 'write_todos', 'ask_user', 'exit_plan', 'task', 'browser_snapshot', 'browser_extract_text', 'browser_navigate', 'browser_click', 'browser_type', 'a2ui_show', 'memory_save', 'memory_forget'])
/** A successful call of one of these changes the project, so what an earlier call returned may no longer be true. */
const CHANGES_STATE = new Set(['write_file', 'edit_file', 'multi_edit', 'git_add', 'git_commit', 'git_switch', 'worker_merge', 'worker_discard', 'spawn_worker', 'bash_kill', 'write_docx', 'write_xlsx', 'office_replace', 'pptx_edit', 'xlsx_write', 'artifact_edit'])

/** The same call and result this many times in a row: add a note to the result. */
export const WARN_AT = 3
/** This many times: the next identical call is refused. */
export const REFUSE_AT = 5

interface Seen {
  result: string
  count: number
}

const hash = (s: string) => createHash('sha1').update(s).digest('hex')

/** The arguments as one string that does not depend on key order. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'null'
}

const WARNING = (n: number) => `[You have made this exact call ${n} times and got this exact result each time, with nothing changed in between. Doing it again will not help. Change something first (read different code, change the command, fix what the error says) or tell the user what is blocking you.]`
const REFUSAL = (name: string, n: number) => `Refused: ${name} was called ${n} times with these exact arguments and returned the same result each time, and nothing has changed since. Do not run it again. Say what is blocking you, or take a different approach.`

export function loopGuard() {
  const chats = new Map<string, Map<string, Seen>>()
  return createMiddleware({
    name: 'loopGuard',
    wrapToolCall: async (request, handler) => {
      const name = request.toolCall.name
      const thread = String((request.runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '')
      let seen = chats.get(thread)
      if (!seen) chats.set(thread, (seen = new Map()))
      const key = REPEATABLE.has(name) ? '' : `${name}:${hash(stable(request.toolCall.args ?? {}))}`
      if (key) {
        const before = seen.get(key)
        if (before && before.count >= REFUSE_AT) return new ToolMessage({ content: REFUSAL(name, before.count), tool_call_id: request.toolCall.id ?? randomUUID(), name, status: 'error' })
      }
      const result = await handler(request)
      try {
        if (!(result instanceof ToolMessage)) return result
        if (CHANGES_STATE.has(name) && result.status !== 'error' && !/^Error/.test(textOf(result.content))) {
          seen.clear()
          return result
        }
        if (!key) return result
        const text = hash(textOf(result.content))
        const before = seen.get(key)
        const entry: Seen = before && before.result === text ? { result: text, count: before.count + 1 } : { result: text, count: 1 }
        seen.set(key, entry)
        if (entry.count !== WARN_AT) return result
        return new ToolMessage({ content: `${textOf(result.content)}\n\n${WARNING(entry.count)}`, tool_call_id: result.tool_call_id, name: result.name, status: result.status })
      } catch {
        return result
      }
    }
  })
}
