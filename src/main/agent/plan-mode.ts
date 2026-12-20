import { randomUUID } from 'node:crypto'
import { interrupt } from '@langchain/langgraph'
import { createMiddleware, ToolMessage, tool } from 'langchain'
import { z } from 'zod'
import type { AskAnswer } from '../../shared/events'
import { readOnlyCommand } from './read-only-shell'

/** Tools that change something: files, commands, checks (which run project scripts) and Office files. Plan mode refuses them. */
export const CHANGES_THINGS = new Set(['write_file', 'edit_file', 'multi_edit', 'bash', 'bash_start', 'bash_kill', 'run_checks', 'git_add', 'git_commit', 'git_switch', 'spawn_worker', 'worker_merge', 'worker_discard', 'write_docx', 'write_xlsx', 'propose_instructions'])

/** The most characters of summary the approval card shows. */
export const SUMMARY_MAX = 240
export const short = (text: string) => {
  const t = text.trim().replace(/\s+/g, ' ')
  return t.length > SUMMARY_MAX ? `${t.slice(0, SUMMARY_MAX - 1).trimEnd()}…` : t
}

export const APPROVE = 'Approve and start'
export const KEEP_PLANNING = 'Keep planning'

export const PLAN_REFUSAL =
  'Plan mode is on, so nothing can be changed yet. Look around with the read-only tools (read_file, ls, search, find_files, the git_ tools, read-only shell commands such as ls, cat and git log, the web), write your plan as a message to the user (what you will change, in which files, in what order, how you will check it, and any risks or open questions), then call exit_plan to ask for approval. You may keep notes or a design doc in an artifact.'

/** The refusal for a shell command in plan mode: what in it is not allowed, and the tool to use instead. */
export const bashRefusal = (reason: string, use?: string) => `Plan mode is on, and this command is not read-only: ${reason}. ${use ? `${use} ` : ''}Plain reads work in bash (ls, cat, head, tail, wc, grep, find without -exec, git status, diff, log, show, blame), alone or joined with ; && || or |. Write your plan as a message to the user, then call exit_plan to ask for approval.`

/** A note added to each message while plan mode is on, so the agent knows without having to hit a refusal first. */
export const PLAN_NOTE = '[Mempengy] Plan mode is on for this chat: do not change anything yet. Explore with read-only tools, write the plan as a message, then call exit_plan to ask the user to approve it.'

const threadOf = (rt: { configurable?: { thread_id?: unknown }; config?: { configurable?: { thread_id?: unknown } } } | undefined): string | undefined => {
  const id = rt?.configurable?.thread_id ?? rt?.config?.configurable?.thread_id
  return id ? String(id) : undefined
}

/** Refuses the tools that change things while the chat is in plan mode. It reads the flag on every call, so approving the plan takes effect at once, in the same run. */
export function planGuard(isPlanning: (threadId: string) => boolean) {
  return createMiddleware({
    name: 'planGuard',
    wrapToolCall: async (request, handler) => {
      const id = threadOf(request.runtime as never)
      if (id && request.toolCall.name === 'bash' && isPlanning(id)) {
        const verdict = readOnlyCommand(String((request.toolCall.args as { command?: unknown } | undefined)?.command ?? ''))
        if (verdict.ok) return handler(request)
        return new ToolMessage({ content: bashRefusal(verdict.reason, verdict.use), tool_call_id: request.toolCall.id ?? randomUUID(), name: request.toolCall.name, status: 'error' })
      }
      if (id && CHANGES_THINGS.has(request.toolCall.name) && isPlanning(id)) return new ToolMessage({ content: PLAN_REFUSAL, tool_call_id: request.toolCall.id ?? randomUUID(), name: request.toolCall.name, status: 'error' })
      return handler(request)
    }
  })
}

export interface PlanToolDeps {
  isPlanning: (threadId: string) => boolean
  setPlanning: (threadId: string, on: boolean) => void
}

/** `exit_plan`: the agent asks the user to approve its plan. Approval turns plan mode off, so the same run can start working. */
export function planTools(deps: PlanToolDeps) {
  return [
    tool(
      async ({ summary }: { summary: string }, cfg: any): Promise<string> => {
        const threadId = cfg?.configurable?.thread_id ? String(cfg.configurable.thread_id) : undefined
        if (!threadId || !deps.isPlanning(threadId)) return 'Plan mode is not on, so there is nothing to approve. Carry on with the work.'
        const callId = String(cfg?.toolCall?.id ?? randomUUID())
        // The full plan is already in the chat above; the card only asks, so it stays short.
        const questions = [{ question: short(summary), header: 'Plan', options: [{ label: APPROVE }, { label: KEEP_PLANNING }], multiSelect: false }]
        // Pauses the run on the question card; resumes with the user's answer.
        const reply = interrupt({ kind: 'ask_user', callId, questions }) as { answers: AskAnswer[] | null } | undefined
        const a = reply?.answers?.[0]
        if (a?.selected.includes(APPROVE) && !a.text?.trim()) {
          deps.setPlanning(threadId, false)
          return 'The user approved the plan. Plan mode is now off. Start implementing it, then run the checks.'
        }
        const words = a?.text?.trim()
        return `The user did not approve the plan yet.${words ? ` They said: ${words}` : ''} Plan mode stays on. Revise the plan and call exit_plan again.`
      },
      {
        name: 'exit_plan',
        description: 'Ask the user to approve your plan so you can start making changes. Only in plan mode. First write the full plan as a message to the user; summary is one or two short sentences, shown on the approval card (longer text is cut off). Do not make any changes until this returns approval.',
        schema: z.object({ summary: z.string().min(1).describe('One or two short sentences: what you will do. Under 240 characters.') })
      }
    )
  ]
}
