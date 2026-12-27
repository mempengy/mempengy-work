// Narrowing a project's test check to the tests that touch the files changed since the last commit, for quick runs while fixing.
import type { Check } from './detect';

export type { Check };

/** Between the sections of what `CHANGED_FILES_COMMAND` prints. */
const SECTION = '@@pengy-section@@';

/**
 * One shell command that prints what the narrowing needs, so it costs one call: whether this is a git repository, the files changed
 * or added since HEAD (deleted ones left out), the tracked files that look like tests, and package.json for the test script.
 */
export const CHANGED_FILES_COMMAND = [
  'git rev-parse --is-inside-work-tree 2>/dev/null || echo no-git',
  `echo '${SECTION}'`,
  '{ git diff --name-only --diff-filter=d HEAD 2>/dev/null; git ls-files --others --exclude-standard 2>/dev/null; } | sort -u',
  `echo '${SECTION}'`,
  "git ls-files 2>/dev/null | grep -E '(^|/)(__tests__|tests?|specs?|e2e)/|[._-](test|spec)\\.[A-Za-z]+$|(^|/)test_[^/]*\\.py$' | head -n 20000",
  `echo '${SECTION}'`,
  'cat package.json 2>/dev/null'
].join('; ');

export interface ChangedFiles {
  isGit: boolean;
  changed: string[];
  testFiles: string[];
  /** The scripts in package.json, when it has any. */
  scripts: Record<string, string>;
}

const linesOf = (text: string | undefined) =>
  (text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** Reads what `CHANGED_FILES_COMMAND` printed. */
export function parseChangedFiles(output: string): ChangedFiles {
  const [gitPart, changedPart, testsPart, packagePart] = output.split(SECTION);
  let scripts: Record<string, string> = {};
  try {
    const parsed = JSON.parse(packagePart?.trim() || '{}') as { scripts?: unknown };
    if (parsed.scripts && typeof parsed.scripts === 'object') {
      scripts = Object.fromEntries(Object.entries(parsed.scripts).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    }
  } catch {
    scripts = {};
  }

  return { isGit: !linesOf(gitPart).includes('no-git'), changed: linesOf(changedPart), testFiles: linesOf(testsPart), scripts };
}

const TEST_FILE = [/(^|\/)(__tests__|tests?|specs?|e2e)\//, /[._-](test|spec)\.[A-Za-z]+$/, /(^|\/)test_[^/]+\.py$/];

export const isTestFile = (path: string): boolean => TEST_FILE.some((pattern) => pattern.test(path));

/** A file's name without its folder, extensions and test markers: `src/a/foo.test.ts`, `test_foo.py` and `foo_test.go` are all "foo". */
export function stemOf(path: string): string {
  const name = path.split('/').pop() ?? path;

  return name
    .replace(/\..*$/, '')
    .replace(/^test_/, '')
    .replace(/[._-](test|spec)$/, '')
    .toLowerCase();
}

/** The test files to run for these changes: the changed tests themselves, and the tests named after a changed source file. */
export function relatedTests(changed: readonly string[], testFiles: readonly string[]): string[] {
  const changedTests = changed.filter(isTestFile);
  const sourceStems = new Set(changed.filter((path) => !isTestFile(path)).map(stemOf));
  const named = testFiles.filter((path) => sourceStems.has(stemOf(path)));

  return [...new Set([...changedTests, ...named])].sort();
}

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
const quoteAll = (paths: readonly string[]) => paths.map(quote).join(' ');

/** What runs a package's own binaries, by the package manager the check runs scripts with. */
const EXEC_BY_RUNNER: Record<string, string> = { 'npm run': 'npx', 'pnpm run': 'pnpm exec', yarn: 'yarn', 'bun run': 'bunx' };

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;

export type Narrowed = { kind: 'command'; command: string; note: string } | { kind: 'skip'; note: string } | { kind: 'full'; note: string };

/** A Node project's test script, run on just the related files, when its runner is one that takes them. */
function nodeTests(check: Check, files: ChangedFiles, tests: string[]): Narrowed | null {
  const script = /^(npm run|pnpm run|yarn|bun run) (\S+)$/.exec(check.command);
  const body = script ? files.scripts[script[2]] : undefined;
  if (!script || !body) {
    return null;
  }

  const exec = EXEC_BY_RUNNER[script[1]];
  const sources = files.changed.filter((path) => SOURCE_FILE.test(path));
  if (/\bvitest\b/.test(body)) {
    return sources.length
      ? {
          kind: 'command',
          command: `${exec} vitest related --run --passWithNoTests ${quoteAll(sources)}`,
          note: `vitest related on ${sources.length} changed files`
        }
      : { kind: 'skip', note: 'no changed source files' };
  }

  if (/\bjest\b/.test(body)) {
    return sources.length
      ? {
          kind: 'command',
          command: `${exec} jest --findRelatedTests --passWithNoTests ${quoteAll(sources)}`,
          note: `jest related tests of ${sources.length} changed files`
        }
      : { kind: 'skip', note: 'no changed source files' };
  }

  const nodeTest = /^((?:node|tsx)(?:\s+--?[\w-]+(?:[ =][\w@./-]+)?)*?)\s+--test\b/.exec(body.trim());
  const mocha = /^mocha\b/.test(body.trim());
  if (!nodeTest && !mocha) {
    return null;
  }

  if (!tests.length) {
    return { kind: 'skip', note: 'no test files match the changed files' };
  }

  const runner = nodeTest ? `${nodeTest[1].startsWith('tsx') ? `${exec} ` : ''}${nodeTest[1]} --test` : `${exec} mocha`;

  return { kind: 'command', command: `${runner} ${quoteAll(tests)}`, note: `${tests.length} related test files` };
}

/** Go packages of the changed Go files. */
function goTests(files: ChangedFiles): Narrowed {
  const packages = [
    ...new Set(files.changed.filter((path) => path.endsWith('.go')).map((path) => `./${path.split('/').slice(0, -1).join('/')}`.replace(/\/$/, '')))
  ];

  return packages.length
    ? { kind: 'command', command: `go test ${quoteAll(packages)}`, note: `${packages.length} changed packages` }
    : { kind: 'skip', note: 'no changed Go files' };
}

/**
 * The test check narrowed to the changes, a reason to skip it, or a reason to run it whole. Only commands this knows take file or
 * package arguments are narrowed; any other runs whole, so a quick run never claims to have tested what it did not.
 */
export function narrowTestCheck(check: Check, files: ChangedFiles): Narrowed {
  if (!files.isGit) {
    return { kind: 'full', note: 'not a git repository, so the changed files are unknown' };
  }

  if (!files.changed.length) {
    return { kind: 'skip', note: 'no files changed since the last commit' };
  }

  const tests = relatedTests(files.changed, files.testFiles);
  const node = nodeTests(check, files, tests);
  if (node) {
    return node;
  }

  if (/^go test\b/.test(check.command)) {
    return goTests(files);
  }

  if (/\bpytest\b/.test(check.command) && !/\s\S+\.py\b/.test(check.command)) {
    const pythonTests = tests.filter((path) => path.endsWith('.py'));

    return pythonTests.length
      ? { kind: 'command', command: `${check.command} ${quoteAll(pythonTests)}`, note: `${pythonTests.length} related test files` }
      : { kind: 'skip', note: 'no test files match the changed files' };
  }

  return { kind: 'full', note: 'its runner does not take a list of files here' };
}
