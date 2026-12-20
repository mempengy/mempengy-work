/** The lines that say what went wrong in a check's output, in the formats of the usual tools. Empty when none is recognized. */
const PATTERNS: RegExp[] = [
  /^.+?\(\d+,\d+\): error TS\d+: .+$/, // tsc
  /^.+?:\d+:\d+ - error TS\d+: .+$/, // tsc --pretty
  /^(FAILED|ERROR) \S+.*$/, // pytest -q
  /^\s*✖ .+$/, // node:test
  /^\s*● .+$/, // jest
  /^--- FAIL: .+$/, // go test
  /^FAIL\s+\S+.*$/, // go test, per package
  /^error(\[E\d+\])?: .+$/, // rustc, cargo
  /^test .+ \.\.\. FAILED$/, // cargo test
  /^\s*\d+:\d+\s+error\s+.+$/, // eslint stylish
  /^.+?:\d+:\d+: [A-Z]+\d* .+$/, // ruff, flake8, mypy-style
  /^\[ERROR\] \S+\.(java|kt|scala|groovy):\[\d+,\d+\] .+$/, // maven compiler
  /^\[ERROR\] (Tests run:.*(Failures|Errors): [1-9].*|Failures:|Errors:|\s+\S+\.\w+:\d+ .+)$/, // maven surefire
  /^\S+ > \S.* FAILED$/, // gradle test
  /^e: (file:\/\/)?\S+\.kt:? ?\(?\d+.*$/ // kotlin compiler
]

const MAX = 30

export function parseFailures(output: string): string[] {
  const seen = new Set<string>()
  const found: string[] = []
  let file = ''
  for (const raw of output.split('\n')) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trimEnd()
    // eslint's stylish format puts the file on its own line above its "line:col error" lines.
    if (/^\/?[\w@./-]+\.\w+$/.test(line.trim()) && !line.startsWith(' ')) file = line.trim()
    if (!PATTERNS.some((p) => p.test(line))) continue
    const entry = /^\s*\d+:\d+\s+error/.test(line) && file ? `${file}:${line.trim()}` : line.trim()
    if (seen.has(entry)) continue
    seen.add(entry)
    found.push(entry)
    if (found.length >= MAX) break
  }
  return found
}

/** The last lines of output, for a failure nothing above recognized. */
export const tailLines = (output: string, n = 40): string => output.replace(/\x1b\[[0-9;]*m/g, '').trimEnd().split('\n').slice(-n).join('\n')
