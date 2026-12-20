import { execFile } from 'node:child_process'
import { tool } from 'langchain'
import { z } from 'zod'
import { scrubbedEnv } from '../sandbox'
import { inWorkspace, relativeTo } from './workspace-path'

const TIMEOUT_MS = 20_000
const MAX_CHARS = 40_000

/**
 * Settings that stop a repository's own configuration from running programs while we only read it: no file-system monitor,
 * no external diff or text conversion, no pager, no optional index locks that would write to the repository.
 */
const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'diff.external=', '-c', 'core.hooksPath=/dev/null', '--no-pager', '--no-optional-locks']

/** Runs `git` with fixed arguments, never through a shell. Resolves to the output, or an `Error: ...` string the model can act on. */
export function runGit(cwd: string, args: string[], git = 'git'): Promise<string> {
  return new Promise((resolve) => {
    execFile(git, [...SAFE, ...args], { cwd, timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: { ...scrubbedEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message).trim()
        if (/not a git repository/i.test(msg)) return resolve('Error: This folder is not a git repository.')
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return resolve('Error: git is not installed or not on the PATH.')
        return resolve(`Error: ${msg.split('\n').slice(0, 5).join('\n')}`)
      }
      resolve(stdout.length > MAX_CHARS ? `${stdout.slice(0, MAX_CHARS)}\n\n[Output truncated at ${MAX_CHARS} characters: narrow it with a path or a smaller range]` : stdout)
    })
  })
}

/** A revision, branch, tag or range typed by the model. It may not look like an option, so it can never add a flag to the command. */
const rev = z
  .string()
  .min(1)
  .max(200)
  .refine((s) => !s.startsWith('-') && !/[\s\0]/.test(s), 'Not a valid revision.')

/** Read-only git for code chats: status, diff, history and blame. Nothing here changes the repository. */
export function gitTools(git = 'git') {
  const root = (cfg: any): string => {
    const workspace = cfg?.configurable?.workspace
    if (!workspace) throw new Error('This chat has no working folder.')
    return workspace
  }
  const pathArg = (workspace: string, p?: string) => (p ? relativeTo(workspace, inWorkspace(workspace, p)) : undefined)
  const guard = (fn: (input: any, workspace: string) => Promise<string>) => async (input: any, cfg: any): Promise<string> => {
    try {
      return (await fn(input, root(cfg))) || '(no output)'
    } catch (e) {
      return `Error: ${e instanceof Error ? e.message : String(e)}`
    }
  }
  return [
    tool(guard((_i, cwd) => runGit(cwd, ['status', '--porcelain=v1', '--branch', '--untracked-files=normal'], git).then((o) => (o.startsWith('Error') ? o : `${o}\n(Lines: XY path. X is staged, Y is unstaged, ?? is untracked.)`))), {
      name: 'git_status',
      description: 'Show the current branch and which files are changed, staged or untracked in the project repository.',
      schema: z.object({})
    }),
    tool(
      guard((i: { staged?: boolean; base?: string; path?: string; stat?: boolean }, cwd) => {
        const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-color']
        if (i.stat) args.push('--stat')
        if (i.staged) args.push('--cached')
        if (i.base) args.push(rev.parse(i.base))
        const p = pathArg(cwd, i.path)
        return runGit(cwd, p ? [...args, '--', p] : args, git)
      }),
      {
        name: 'git_diff',
        description: 'Show changes in the repository. By default the unstaged changes in the working tree; staged: true shows what is staged; base compares the working tree to a revision (e.g. "main" or "HEAD~3"); base "A..B" compares two revisions. Use stat: true for a summary and path to limit to one file or folder.',
        schema: z.object({ staged: z.boolean().optional(), base: z.string().optional(), path: z.string().optional(), stat: z.boolean().optional() })
      }
    ),
    tool(
      guard((i: { limit?: number; path?: string; author?: string; grep?: string; rev?: string }, cwd) => {
        const args = ['log', '--no-color', '--decorate=short', '--date=short', '--format=%h %ad %an  %s%d', `-n${Math.min(i.limit ?? 20, 100)}`]
        if (i.author) args.push(`--author=${i.author}`)
        if (i.grep) args.push(`--grep=${i.grep}`, '--regexp-ignore-case')
        if (i.rev) args.push(rev.parse(i.rev))
        const p = pathArg(cwd, i.path)
        return runGit(cwd, p ? [...args, '--', p] : args, git)
      }),
      {
        name: 'git_log',
        description: 'Show recent commits, one per line (hash, date, author, subject). Filter by path, author or a message search; rev picks the branch or range to start from.',
        schema: z.object({ limit: z.number().int().min(1).max(100).optional(), path: z.string().optional(), author: z.string().optional(), grep: z.string().optional(), rev: z.string().optional() })
      }
    ),
    tool(
      guard((i: { rev: string; path?: string; stat?: boolean }, cwd) => {
        const args = ['show', '--no-ext-diff', '--no-textconv', '--no-color', i.stat ? '--stat' : '--patch', rev.parse(i.rev)]
        const p = pathArg(cwd, i.path)
        return runGit(cwd, p ? [...args, '--', p] : args, git)
      }),
      {
        name: 'git_show',
        description: 'Show one commit: its message and its changes. Use stat: true for just the list of files, and path to see the change to one file.',
        schema: z.object({ rev: z.string(), path: z.string().optional(), stat: z.boolean().optional() })
      }
    ),
    tool(
      guard((i: { path: string; start?: number; end?: number; rev?: string }, cwd) => {
        const args = ['blame', '--date=short']
        if (i.start) args.push('-L', `${i.start},${i.end ?? i.start + 40}`)
        if (i.rev) args.push(rev.parse(i.rev))
        return runGit(cwd, [...args, '--', pathArg(cwd, i.path)!], git)
      }),
      {
        name: 'git_blame',
        description: 'Show who last changed each line of a file, and in which commit. Give start (and end) to blame only a range of lines.',
        schema: z.object({ path: z.string(), start: z.number().int().min(1).optional(), end: z.number().int().min(1).optional(), rev: z.string().optional() })
      }
    )
  ]
}
