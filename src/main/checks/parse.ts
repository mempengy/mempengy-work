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

const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

/** Up to MAX_DETAIL_LINES of indented or assertion context directly following a headline, and the last line they take. */
function detailsAfter(lines: string[], headlineIndex: number): { details: string[]; end: number } {
  const details: string[] = [];
  let end = headlineIndex;
  for (let j = headlineIndex + 1; j < lines.length && details.length < MAX_DETAIL_LINES; j++) {
    const next = lines[j];
    if (!next.trim() || PATTERNS.some((pattern) => pattern.test(next)) || !DETAIL_LINE.test(next)) {
      break;
    }

    const clipped = next.length > MAX_DETAIL_CHARS ? `${next.slice(0, MAX_DETAIL_CHARS)}…` : next;
    details.push(`  ${clipped.trim()}`);
    end = j;
  }

  return { details, end };
}

export function parseFailures(output: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  const lines = output.split('\n').map((line) => stripAnsi(line).trimEnd());
  let file = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // eslint's stylish format puts the file on its own line above its "line:col error" lines.
    if (/^\/?[\w@./-]+\.\w+$/.test(line.trim()) && !line.startsWith(' ')) {
      file = line.trim();
    }

    if (!PATTERNS.some((pattern) => pattern.test(line))) {
      continue;
    }

    const headline = /^\s*\d+:\d+\s+error/.test(line) && file ? `${file}:${line.trim()}` : line.trim();
    if (seen.has(headline)) {
      continue;
    }

    seen.add(headline);
    const { details, end } = detailsAfter(lines, i);
    i = end;
    found.push(details.length ? `${headline}\n${details.join('\n')}` : headline);
    if (found.length >= MAX) {
      break;
    }
  }

  return found;
}

/** The last lines of output, for a failure nothing above recognized. */
export const tailLines = (output: string, lineCount = 40): string => stripAnsi(output).trimEnd().split('\n').slice(-lineCount).join('\n');
