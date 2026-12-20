import { existsSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

/** A command that reports problems in one edited file, and how to read what it prints. */
export interface DiagnosticsPlan {
  name: string
  command: string
  /** Lines about `file` in the command's output, and how many lines are about other files. */
  pick: (output: string, file: string) => { lines: string[]; elsewhere: number }
}

const TS_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** The nearest tsconfig.json at or above the file's folder, but not above the project root. */
function tsconfigFor(root: string, file: string): string | null {
  let dir = dirname(join(root, file))
  for (;;) {
    const candidate = join(dir, 'tsconfig.json')
    if (existsSync(candidate)) return candidate
    if (dir === root || !dir.startsWith(root)) return null
    dir = dirname(dir)
  }
}

/** `src/a.ts(3,5): error TS2322: message` plus the indented lines that continue it. */
export function pickTsc(output: string, file: string): { lines: string[]; elsewhere: number } {
  const lines: string[] = []
  let elsewhere = 0
  let mine = false
  for (const line of output.split('\n')) {
    const m = /^(.+?)\((\d+),(\d+)\): (?:error|warning) (TS\d+): (.*)$/.exec(line)
    if (m) {
      mine = m[1].split(sep).join('/').replace(/^\.\//, '') === file.split(sep).join('/')
      if (mine) lines.push(`${m[1]}:${m[2]}:${m[3]} ${m[4]} ${m[5]}`)
      else elsewhere++
    } else if (mine && /^\s+\S/.test(line)) lines.push(`  ${line.trim()}`)
  }
  return { lines, elsewhere }
}

/** `File "a.py", line 3` then the code, a caret and `SyntaxError: ...`, as py_compile prints it. */
export function pickPython(output: string, file: string): { lines: string[]; elsewhere: number } {
  const at = /File "([^"]+)", line (\d+)/.exec(output)
  const msg = /^(\w*Error): (.*)$/m.exec(output)
  if (!at || !msg) return { lines: [], elsewhere: 0 }
  return { lines: [`${file}:${at[2]} ${msg[1]}: ${msg[2]}`], elsewhere: 0 }
}

/**
 * What to run after a file was edited, or null when there is nothing cheap and sound to run. TypeScript and JavaScript use the
 * project's own `tsc` (a full check of its tsconfig, then only this file's problems are shown); Python is a syntax check.
 * Run these in the sandbox, never in the app: the project's tools are the project's code.
 */
export function diagnosticsPlan(root: string, rel: string): DiagnosticsPlan | null {
  const file = rel.replace(/^\/+/, '')
  if (TS_FILE.test(file)) {
    const config = tsconfigFor(root, file)
    if (!config || !existsSync(join(root, 'node_modules', '.bin', 'tsc'))) return null
    return { name: 'tsc', command: `node_modules/.bin/tsc --noEmit --pretty false -p ${quote(relative(root, config) || 'tsconfig.json')}`, pick: pickTsc }
  }
  if (file.endsWith('.py')) return { name: 'python', command: `python3 -m py_compile ${quote(file)}`, pick: pickPython }
  return null
}

/** The note added to an edit's result: this file's problems, or nothing when it is clean. */
export function describeDiagnostics(plan: DiagnosticsPlan, output: string, file: string): string | null {
  const { lines, elsewhere } = plan.pick(output, file)
  const tail = elsewhere ? `\n(${elsewhere} more problem${elsewhere === 1 ? '' : 's'} in other files; run_checks shows them.)` : ''
  if (!lines.length) return elsewhere ? `[${plan.name}: no problems in ${file}.${tail}]` : null
  const shown = lines.slice(0, 15)
  const count = lines.filter((l) => !l.startsWith(' ')).length
  return `[${plan.name}: ${count} problem${count === 1 ? '' : 's'} in ${file}\n${shown.join('\n')}${lines.length > shown.length ? '\n…' : ''}${tail}]`
}
