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
];

/** Indented or assertion/diff detail lines immediately under a failure headline (keeps expected-vs-actual without dumping whole logs). */
const DETAIL_LINE = /^(?:\s+\S|E\s+\S|[+\-]{1,3}\s|AssertionError|Expected:|Received:|Actual:|-->\s|\|\s|\[ERROR\]\s{2,}\S)/;

const MAX = 30;
const MAX_DETAIL_LINES = 5;
const MAX_DETAIL_CHARS = 240;

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

export function parseFailures(output: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  const lines = output.split('\n').map((l) => stripAnsi(l).trimEnd());
  let file = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // eslint's stylish format puts the file on its own line above its "line:col error" lines.
    if (/^\/?[\w@./-]+\.\w+$/.test(line.trim()) && !line.startsWith(' ')) {
      file = line.trim();
    }

    if (!PATTERNS.some((p) => p.test(line))) {
      continue;
    }

    const headline = /^\s*\d+:\d+\s+error/.test(line) && file ? `${file}:${line.trim()}` : line.trim();
    if (seen.has(headline)) {
      continue;
    }

    seen.add(headline);

    // Collect up to MAX_DETAIL_LINES of indented/assertion context directly following this headline.
    const details: string[] = [];
    for (let j = i + 1; j < lines.length && details.length < MAX_DETAIL_LINES; j++) {
      const next = lines[j];
      if (!next.trim() || PATTERNS.some((p) => p.test(next))) {
        break;
      }

      if (!DETAIL_LINE.test(next)) {
        break;
      }

      const clipped = next.length > MAX_DETAIL_CHARS ? `${next.slice(0, MAX_DETAIL_CHARS)}…` : next;
      details.push(`  ${clipped.trim()}`);
      i = j;
    }

    found.push(details.length ? `${headline}\n${details.join('\n')}` : headline);
    if (found.length >= MAX) {
      break;
    }
  }

  return found;
}

/** The last lines of output, for a failure nothing above recognized. */
export const tailLines = (output: string, n = 40): string => stripAnsi(output).trimEnd().split('\n').slice(-n).join('\n');
