import { tool } from 'langchain'
import { z } from 'zod'
import type { JobManager } from '../jobs'

const threadOf = (cfg: any): string => {
  const id = cfg?.configurable?.thread_id
  if (!id) throw new Error('No thread for this call.')
  return String(id)
}
const safe = (f: (a: any, cfg: any) => unknown) => async (a: any, cfg: any): Promise<string> => {
  try {
    return String(await f(a, cfg))
  } catch (e: any) {
    return `Error: ${e?.message ?? e}`
  }
}
const ago = (t: number) => `${Math.max(0, Math.round((Date.now() - t) / 1000))}s`
const line = (j: { id: string; name: string; status: string; exitCode: number | null; startedAt: number; endedAt: number | null }) =>
  `${j.id} "${j.name}" ${j.status}${j.exitCode !== null ? ` (exit ${j.exitCode})` : ''}, ${ago(j.startedAt)}${j.endedAt ? ` run` : ' so far'}`

/**
 * Long commands that outlive one tool call: a build, a dev server, a test run. The command runs in the task's folder.
 * Output is read in pieces, by offset, so a chatty job never floods the conversation.
 */
export function jobTools(jobs: JobManager, rootOf: (threadId: string) => string | null) {
  return [
    tool(safe(async ({ command, name }, cfg) => {
      const t = threadOf(cfg)
      const cwd = rootOf(t)
      if (!cwd) throw new Error('This task has no working folder.')
      const j = jobs.start(t, cwd, command, name)
      return `Started job ${j.id}. It keeps running while you work; read it with bash_output and check it with bash_status.`
    }), {
      name: 'bash_start',
      description: 'Start a shell command in the background and return at once with a job id. Use it for anything that takes more than about a minute or never ends (builds, test suites, dev servers, watchers). The user sees it under Background tasks. For quick commands use execute instead.',
      schema: z.object({ command: z.string().describe('The shell command'), name: z.string().optional().describe('A short label for the user, such as "Build" or "Dev server"') })
    }),
    tool(safe(async ({ job_id }, cfg) => {
      const t = threadOf(cfg)
      if (job_id) {
        const j = jobs.get(job_id)
        if (!j || j.threadId !== t) throw new Error('No such job in this task.')
        return line(j)
      }
      const l = jobs.list(t)
      return l.length ? l.map(line).join('\n') : 'No background jobs in this task.'
    }), {
      name: 'bash_status',
      description: 'Status of one background job, or of all this task\'s jobs when job_id is left out.',
      schema: z.object({ job_id: z.string().optional() })
    }),
    tool(safe(async ({ job_id, from }, cfg) => {
      const j = jobs.get(job_id)
      if (!j || j.threadId !== threadOf(cfg)) throw new Error('No such job in this task.')
      const o = jobs.output(job_id, from ?? 0)
      const text = o.text.length > 20_000 ? '...' + o.text.slice(-20_000) : o.text
      return `${o.skipped ? `[${o.skipped} earlier bytes were dropped]\n` : ''}${text || '(no new output)'}\n[status: ${j.status}${j.exitCode !== null ? `, exit ${j.exitCode}` : ''}; next offset ${o.next}]`
    }), {
      name: 'bash_output',
      description: 'Read output of a background job from a byte offset. Pass the "next offset" from the last read to get only new output.',
      schema: z.object({ job_id: z.string(), from: z.number().optional().describe('Byte offset, default 0') })
    }),
    tool(safe(async ({ job_id }, cfg) => {
      const j = jobs.get(job_id)
      if (!j || j.threadId !== threadOf(cfg)) throw new Error('No such job in this task.')
      jobs.kill(job_id)
      return `Stopping job ${job_id}.`
    }), {
      name: 'bash_kill',
      description: 'Stop a background job and its child processes.',
      schema: z.object({ job_id: z.string() })
    })
  ]
}
