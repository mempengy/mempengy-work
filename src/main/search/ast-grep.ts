import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, sep } from 'node:path'
import { MAX_CHARS } from './ripgrep'
import type { AstQuery, AstSearchResult } from './types'

const TIMEOUT_MS = 20_000
const MAX_BUFFER = 16 * 1024 * 1024
export const AST_DEFAULT_LIMIT = 100
export const AST_MAX_LIMIT = 500
const MAX_LINE_CHARS = 300
const MAX_SNIPPET_LINES = 8

function platformPackages(): string[] {
  const { platform, arch } = process
  if (platform === 'darwin') return [`@ast-grep/cli-darwin-${arch}`]
  if (platform === 'win32') return [`@ast-grep/cli-win32-${arch}-msvc`]
  if (platform === 'linux') return [`@ast-grep/cli-linux-${arch}-gnu`, `@ast-grep/cli-linux-${arch}-musl`]
  return []
}

/** The binary the `@ast-grep/cli-<platform>-<arch>` package ships for this machine, found from the app's own folder. */
function packagedAstGrep(): string | null {
  const name = process.platform === 'win32' ? 'ast-grep.exe' : 'ast-grep'
  const req = createRequire(join(process.cwd(), 'package.json'))
  for (const pkg of platformPackages()) {
    try {
      const found = req.resolve(`${pkg}/${name}`)
      // Inside an asar archive a binary cannot run; electron-builder unpacks it next to the archive.
      const unpacked = found.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`)
      const hit = [unpacked, found].find((p) => existsSync(p))
      if (hit) return hit
    } catch {
      // Try next platform variant (e.g. musl after gnu on Linux).
    }
  }
  return null
}

/** Where a bundled ast-grep binary would be: next to the app's resources when packaged, else the one from the npm package. */
export function bundledAstGrep(): string | null {
  const resources = (process as { resourcesPath?: string }).resourcesPath
  const name = process.platform === 'win32' ? 'ast-grep.exe' : 'ast-grep'
  const candidates = [resources && join(resources, 'bin', name), join(process.cwd(), 'resources', 'bin', name)]
  return candidates.find((p): p is string => !!p && existsSync(p)) ?? packagedAstGrep()
}

const run = (bin: string, args: string[], cwd: string) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(bin, args, { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as unknown as { code: number }).code) : -1) : 0
      // Exit 1 means "no matches"; anything else with no stdout is a real failure (bad lang, missing binary, timeout).
      if (err && code !== 1 && !stdout) {
        const msg = stderr?.split('\n').find((l) => l.trim()) ?? err.message.split('\n').find((l) => l.trim() && !l.startsWith('Command failed')) ?? err.message
        return reject(new Error(msg.replace(/^error:\s*/i, '')))
      }
      resolve({ code, stdout, stderr })
    })
  })

/** Whether an ast-grep that runs exists at `bin`. Checks `--version` so Linux's `sg` (set-group) is never mistaken for ast-grep. */
export async function astGrepWorks(bin: string): Promise<boolean> {
  try {
    return (await run(bin, ['--version'], process.cwd())).stdout.startsWith('ast-grep')
  } catch {
    return false
  }
}

export interface AstMatch {
  file: string
  /** 1-based start line. */
  startLine: number
  /** 1-based end line. */
  endLine: number
  /** 0-based start column, for deterministic tie-breaking. */
  startCol: number
  /** Full source lines covered by the match. */
  lines: string
}

interface RawMatch {
  file?: unknown
  lines?: unknown
  text?: unknown
  range?: {
    start?: { line?: unknown; column?: unknown }
    end?: { line?: unknown }
  }
}

/** Parses `ast-grep run --json=stream` output into sorted matches. */
export function parseAstMatches(stdout: string): AstMatch[] {
  const out: AstMatch[] = []
  for (const raw of stdout.split('\n')) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const m = JSON.parse(trimmed) as RawMatch
    if (typeof m.file !== 'string') continue
    const startLine = typeof m.range?.start?.line === 'number' ? m.range.start.line + 1 : 1
    const endLine = typeof m.range?.end?.line === 'number' ? m.range.end.line + 1 : startLine
    const startCol = typeof m.range?.start?.column === 'number' ? m.range.start.column : 0
    const lines = typeof m.lines === 'string' ? m.lines : typeof m.text === 'string' ? m.text : ''
    out.push({ file: m.file.replace(/^\.\//, ''), startLine, endLine, startCol, lines })
  }
  out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.startLine - b.startLine || a.startCol - b.startCol))
  return out
}

const clipLine = (s: string) => (s.length > MAX_LINE_CHARS ? `${s.slice(0, MAX_LINE_CHARS)}…` : s)

/** Formats sorted AST matches into compact `path:line:text` blocks, capped by match count and total characters. */
export function formatAstMatches(matches: readonly AstMatch[], limit: number, warning?: string): AstSearchResult {
  const blocks: string[] = []
  let count = 0
  let chars = 0
  let truncated = false

  for (const m of matches) {
    if (count >= limit) {
      truncated = true
      break
    }
    const split = m.lines.split(/\r?\n/)
    let block: string
    if (split.length <= 1) {
      block = `${m.file}:${m.startLine}:${clipLine(split[0] ?? '')}`
    } else {
      const shown = split.slice(0, MAX_SNIPPET_LINES).map((line, i) => `  ${m.startLine + i}: ${clipLine(line)}`)
      const extra = split.length - MAX_SNIPPET_LINES
      if (extra > 0) shown.push(`  … (+${extra} more line${extra === 1 ? '' : 's'})`)
      block = `${m.file}:${m.startLine}-${m.endLine}:\n${shown.join('\n')}`
    }
    const added = block.length + (blocks.length ? 1 : 0)
    if (chars + added > MAX_CHARS) {
      truncated = true
      break
    }
    blocks.push(block)
    chars += added
    count++
  }

  return { text: blocks.join('\n'), matches: count, truncated, ...(warning ? { warning } : {}) }
}

function extractWarning(stderr: string): string | undefined {
  const line = stderr.split('\n').find((l) => /^Warning:/i.test(l.trim()))
  return line?.trim()
}

/** Structural code search with ast-grep: matches AST patterns across 20+ languages, honors .gitignore, skips .git and node_modules. */
export class AstGrepBackend {
  readonly name = 'ast-grep'
  constructor(private bin: string) {}

  async search(root: string, q: AstQuery): Promise<AstSearchResult> {
    const limit = Math.max(1, Math.min(q.limit ?? AST_DEFAULT_LIMIT, AST_MAX_LIMIT))
    const args = ['run', '--pattern', q.pattern, '--json=stream', '--globs', '!.git', '--globs', '!node_modules']
    if (q.lang) args.push('--lang', q.lang)
    if (q.glob) args.push('--globs', q.glob)
    args.push('--', q.path || '.')
    const { stdout, stderr } = await run(this.bin, args, root)
    return formatAstMatches(parseAstMatches(stdout), limit, extractWarning(stderr))
  }
}
