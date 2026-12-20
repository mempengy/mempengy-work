import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, sep } from 'node:path'
import type { FilesQuery, FilesResult, SearchBackend, SearchResult, TextQuery } from './types'

const TIMEOUT_MS = 20_000
const MAX_BUFFER = 16 * 1024 * 1024
export const MAX_CHARS = 30_000
export const DEFAULT_LIMIT = 200
export const MAX_FILES = 500
const COMMON = ['--color', 'never', '--no-require-git', '--hidden', '-g', '!.git', '-g', '!node_modules']

/** The binary the `@vscode/ripgrep-<platform>-<arch>` package ships for this machine, found from the app's own folder. */
function packagedRipgrep(): string | null {
  const name = process.platform === 'win32' ? 'rg.exe' : 'rg'
  try {
    const found = createRequire(join(process.cwd(), 'package.json')).resolve(`@vscode/ripgrep-${process.platform}-${process.arch}/bin/${name}`)
    // Inside an asar archive a binary cannot run; electron-builder unpacks it next to the archive.
    const unpacked = found.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`)
    return [unpacked, found].find((p) => existsSync(p)) ?? null
  } catch {
    return null
  }
}

/** Where a bundled ripgrep binary would be: next to the app's resources when packaged, else the one from the npm package. */
export function bundledRipgrep(): string | null {
  const resources = (process as { resourcesPath?: string }).resourcesPath
  const name = process.platform === 'win32' ? 'rg.exe' : 'rg'
  const candidates = [resources && join(resources, 'bin', name), join(process.cwd(), 'resources', 'bin', name)]
  return candidates.find((p): p is string => !!p && existsSync(p)) ?? packagedRipgrep()
}

const run = (bin: string, args: string[], cwd: string) =>
  new Promise<{ code: number; stdout: string }>((resolve, reject) => {
    execFile(bin, args, { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (err, stdout) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as unknown as { code: number }).code) : -1) : 0
      // Exit 1 means "no matches"; anything else with no output is a real failure (bad regex, missing binary, timeout).
      if (err && code !== 1 && !stdout) return reject(new Error(err.message.split('\n').find((l) => l.trim() && !l.startsWith('Command failed')) ?? err.message))
      resolve({ code, stdout })
    })
  })

/** Whether a ripgrep that runs exists at `bin`. */
export async function ripgrepWorks(bin: string): Promise<boolean> {
  try {
    return (await run(bin, ['--version'], process.cwd())).stdout.startsWith('ripgrep')
  } catch {
    return false
  }
}

/** Search with ripgrep: it honors .gitignore (even outside a git repository), skips .git and node_modules, and is fast on large trees. */
export class RipgrepBackend implements SearchBackend {
  readonly name = 'ripgrep'
  constructor(private bin: string) {}

  async text(root: string, q: TextQuery): Promise<SearchResult> {
    const limit = Math.max(1, Math.min(q.limit ?? DEFAULT_LIMIT, 1000))
    const args = ['--line-number', '--with-filename', '--no-heading', '--max-columns', '300', '--max-columns-preview', ...COMMON]
    if (q.ignoreCase) args.push('-i')
    if (q.fixed) args.push('-F')
    if (q.context && q.context > 0) args.push('-C', String(Math.min(q.context, 10)))
    if (q.glob) args.push('-g', q.glob)
    args.push('-e', q.pattern, '--', q.path || '.')
    const { stdout } = await run(this.bin, args, root)
    // With an explicit "." ripgrep prefixes every path with "./"; the model and the Node backend use plain relative paths.
    return shape(stdout.replace(/^\.\//gm, ''), limit, q.context ?? 0)
  }

  async files(root: string, q: FilesQuery): Promise<FilesResult> {
    const args = ['--files', ...COMMON]
    if (q.glob) args.push('-g', q.glob)
    args.push('--', q.path || '.')
    const { stdout } = await run(this.bin, args, root)
    const all = stdout.split('\n').filter(Boolean).map((p) => p.replace(/^\.\//, '')).sort()
    const limit = Math.min(q.limit ?? MAX_FILES, MAX_FILES)
    return { files: all.slice(0, limit), truncated: all.length > limit }
  }
}

/** Caps the output by matching lines and characters; context lines do not count as matches. */
export function shape(stdout: string, limit: number, context: number): SearchResult {
  const lines = stdout.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const out: string[] = []
  let matches = 0
  let chars = 0
  let truncated = false
  for (const line of lines) {
    const isMatch = context === 0 || /^[^\n]*?:\d+:/.test(line)
    if (isMatch && matches >= limit) {
      truncated = true
      break
    }
    if (chars + line.length + 1 > MAX_CHARS) {
      truncated = true
      break
    }
    if (isMatch) matches++
    out.push(line)
    chars += line.length + 1
  }
  return { text: out.join('\n'), matches, truncated }
}
