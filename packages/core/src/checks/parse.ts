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
/** Failures read before repeats are grouped, so a message repeated in many files is counted, not cut off. */
const MAX_READ = 400;
/** A message seen this many times or more is shown once, with where it is. */
const GROUP_AT = 3;
const GROUP_PLACES = 4;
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
    if (found.length >= MAX_READ) {
      break;
    }
  }

  return groupRepeated(found).slice(0, MAX);
}

/** Where a one-line failure is, and what it says: `a.ts(3,5): error TS2304: …`, `a.ts:3:5 - error …`, `a.py:3:5: E501 …`. */
const LOCATED = /^(\S.*?(?:\(\d+,\d+\)|:\d+(?::\d+)?))(?::\s*|\s+-\s+|\s+)((?:error|warning|[A-Z]+\d+)\b.*)$/;

/**
 * The same message in many places (one renamed type, one lint rule) is shown once, with how many times and the first few places, so
 * the report has room for the other failures. Failures with detail lines under them, and messages seen fewer times, stay as they are.
 */
export function groupRepeated(failures: readonly string[]): string[] {
  const places = new Map<string, string[]>();
  for (const failure of failures) {
    const located = failure.includes('\n') ? null : LOCATED.exec(failure);
    if (located) {
      places.set(located[2], [...(places.get(located[2]) ?? []), located[1]]);
    }
  }

  const shown = new Set<string>();

  return failures.flatMap((failure) => {
    const located = failure.includes('\n') ? null : LOCATED.exec(failure);
    const where = located ? (places.get(located[2]) ?? []) : [];
    if (!located || where.length < GROUP_AT) {
      return [failure];
    }

    if (shown.has(located[2])) {
      return [];
    }

    shown.add(located[2]);
    const more = where.length - GROUP_PLACES;

    return [`${located[2]} (${where.length} times: ${where.slice(0, GROUP_PLACES).join(', ')}${more > 0 ? ` and ${more} more` : ''})`];
  });
}

/** The last lines of output, for a failure nothing above recognized. */
export const tailLines = (output: string, lineCount = 40): string => stripAnsi(output).trimEnd().split('\n').slice(-lineCount).join('\n');
