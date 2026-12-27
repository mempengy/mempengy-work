// The harness features that save a coding run steps: the changed lines in an edit's result, checks narrowed to the changes,
// compact check reports and the code outline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolMessage } from 'langchain';
import { changedRanges, editWindows, showEditedLines } from '@mempengy/core/agent/edit-windows';
import { CHANGED_FILES_COMMAND, narrowTestCheck, parseChangedFiles, relatedTests, stemOf, type ChangedFiles } from '@mempengy/core/checks/related';
import { groupRepeated, parseFailures } from '@mempengy/core/checks/parse';
import { formatChecks } from '@mempengy/core/checks/run';
import { checkTools } from '@mempengy/core/agent/tools/check-tools';
import { formatOutline } from '@mempengy/core/agent/tools/outline';
import { searchTools } from '@mempengy/core/agent/tools/search-tools';
import { SearchService } from '@mempengy/core/search';
import { localSearch } from '@mempengy/core/workspace';
import { codingPrompt } from '@mempengy/core/agent/prompts';

const dir = () => mkdtempSync(join(tmpdir(), 'harness-'));
const write = (root: string, file: string, text: string) => {
  mkdirSync(join(root, file, '..'), { recursive: true });
  writeFileSync(join(root, file), text);
};

type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

test('the coding prompt asks for independent calls in one step and no read to confirm an edit', () => {
  const prompt = codingPrompt({ enabled: true, network: false }, '');
  assert.match(prompt, /make all of those calls in the same step/);
  assert.match(prompt, /do not read the file again to confirm it/);
  assert.match(prompt, /Explore only until you can name the files and lines to change/);
});

test('changed ranges carry context, merge where they touch and skip deletions', () => {
  const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
  assert.deepEqual(changedRanges(text, ['line 10']), [{ from: 7, to: 13 }]);
  assert.deepEqual(changedRanges(text, ['line 10', 'line 14']), [{ from: 7, to: 17 }]);
  assert.deepEqual(changedRanges(text, ['line 2', 'line 25', '']), [
    { from: 1, to: 5 },
    { from: 22, to: 28 }
  ]);
  assert.deepEqual(changedRanges(text, ['not there']), []);
});

test('edit windows are numbered like read_file and capped', () => {
  const text = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
  const shown = editWindows(text, ['line 100']);
  assert.match(shown, /^ {4}97\tline 97\n/);
  assert.match(shown, /\n {3}103\tline 103$/);
  const long = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');
  const capped = editWindows(text, [long]);
  assert.equal(capped.split('\n').filter((line) => /^\s+\d+\t/.test(line)).length, 40);
  assert.match(capped, /more changed lines; read_file with a range/);
});

test('a successful edit result shows the changed lines; a failed one is left alone', async () => {
  const workspace = dir();
  write(workspace, 'src/a.ts', 'const a = 1;\nconst b = 2;\nconst c = 3;\n');
  const middleware = showEditedLines() as unknown as Middleware;
  const request = (name: string, args: Record<string, unknown>) => ({ toolCall: { id: 'call', name, args }, runtime: { configurable: { workspace } } });
  const ok = await middleware.wrapToolCall(
    request('edit_file', { file_path: '/src/a.ts', old_string: 'const b = 2;', new_string: 'const b = 20;' }),
    async () => {
      write(workspace, 'src/a.ts', 'const a = 1;\nconst b = 20;\nconst c = 3;\n');

      return new ToolMessage({ content: "Successfully replaced 1 instance(s) of the string in '/src/a.ts'", tool_call_id: 'call', name: 'edit_file' });
    }
  );
  assert.match(String(ok.content), /The changed lines now read:\n {5}1\tconst a = 1;\n {5}2\tconst b = 20;/);

  const multi = await middleware.wrapToolCall(
    request('multi_edit', { path: 'src/a.ts', edits: [{ old_string: 'const c = 3;', new_string: 'const c = 30;' }] }),
    async () => {
      write(workspace, 'src/a.ts', 'const a = 1;\nconst b = 20;\nconst c = 30;\n');

      return new ToolMessage({ content: 'Applied 1 edit to src/a.ts (1 replacement).', tool_call_id: 'call', name: 'multi_edit' });
    }
  );
  assert.match(String(multi.content), /3\tconst c = 30;/);

  const failed = await middleware.wrapToolCall(
    request('edit_file', { file_path: '/src/a.ts', old_string: 'zzz', new_string: 'const a = 1;' }),
    async () => new ToolMessage({ content: 'Error: String not found in file', tool_call_id: 'call', name: 'edit_file', status: 'error' })
  );
  assert.equal(failed.content, 'Error: String not found in file');
});

test('related tests are the changed tests and those named after a changed source file', () => {
  assert.equal(stemOf('src/a/foo.test.ts'), 'foo');
  assert.equal(stemOf('tests/test_foo.py'), 'foo');
  assert.equal(stemOf('pkg/foo_test.go'), 'foo');
  assert.deepEqual(relatedTests(['src/foo.ts', 'tests/bar.test.ts', 'README.md'], ['tests/foo.test.ts', 'tests/bar.test.ts', 'tests/baz.test.ts']), [
    'tests/bar.test.ts',
    'tests/foo.test.ts'
  ]);
});

test('what the changed-files command prints is read in its sections', () => {
  const output = [
    'true',
    '@@pengy-section@@',
    'src/a.ts',
    'src/b.ts',
    '@@pengy-section@@',
    'tests/a.test.ts',
    '@@pengy-section@@',
    '{"scripts":{"test":"vitest run"}}'
  ].join('\n');
  assert.deepEqual(parseChangedFiles(output), {
    isGit: true,
    changed: ['src/a.ts', 'src/b.ts'],
    testFiles: ['tests/a.test.ts'],
    scripts: { test: 'vitest run' }
  });
  assert.equal(parseChangedFiles('no-git\n@@pengy-section@@\n@@pengy-section@@\n@@pengy-section@@\n').isGit, false);
});

test('the test check is narrowed only for runners that take files or packages', () => {
  const files = (scripts: Record<string, string>, changed = ['src/foo.ts']): ChangedFiles => ({
    isGit: true,
    changed,
    testFiles: ['tests/foo.test.ts'],
    scripts
  });
  const test = { name: 'test', command: 'npm run test' };
  assert.deepEqual(narrowTestCheck(test, files({ test: 'vitest run' })), {
    kind: 'command',
    command: "npx vitest related --run --passWithNoTests 'src/foo.ts'",
    note: 'vitest related on 1 changed files'
  });
  assert.match(
    (narrowTestCheck(test, files({ test: 'jest' })) as { command: string }).command,
    /^npx jest --findRelatedTests --passWithNoTests 'src\/foo\.ts'$/
  );
  assert.equal(
    (narrowTestCheck(test, files({ test: 'node --import tsx --test "tests/**/*.test.ts"' })) as { command: string }).command,
    "node --import tsx --test 'tests/foo.test.ts'"
  );
  assert.equal(
    (narrowTestCheck(test, files({ test: 'tsx --test "tests/**/*.test.ts"' })) as { command: string }).command,
    "npx tsx --test 'tests/foo.test.ts'"
  );
  assert.equal(narrowTestCheck(test, files({ test: 'node --test' }, ['src/other.ts'])).kind, 'skip');
  assert.equal(narrowTestCheck(test, files({ test: 'make test' })).kind, 'full');
  assert.equal(narrowTestCheck(test, { ...files({}), isGit: false }).kind, 'full');
  assert.equal(narrowTestCheck(test, files({}, [])).kind, 'skip');
  assert.equal(
    (narrowTestCheck({ name: 'test', command: 'go test ./...' }, { ...files({}), changed: ['pkg/x/a.go', 'main.go'] }) as { command: string }).command,
    "go test './pkg/x' '.'"
  );
  assert.equal(
    (
      narrowTestCheck({ name: 'test', command: 'python -m pytest -q' }, { ...files({}), changed: ['app/foo.py'], testFiles: ['tests/test_foo.py'] }) as {
        command: string;
      }
    ).command,
    "python -m pytest -q 'tests/test_foo.py'"
  );
});

test('run_checks with changed runs the narrowed test check under an id of its own and says it does not verify', async () => {
  const workspace = dir();
  write(
    workspace,
    '.pengy/checks.json',
    JSON.stringify({
      checks: [
        { name: 'typecheck', command: 'tc' },
        { name: 'test', command: 'go test ./...' }
      ]
    })
  );
  const ran: string[] = [];
  const outputs: Record<string, string> = {
    [CHANGED_FILES_COMMAND]: ['true', '@@pengy-section@@', 'pkg/a.go', '@@pengy-section@@', '@@pengy-section@@', ''].join('\n')
  };
  const deps = {
    exec: {
      execute: async (request: { command: string }) => {
        ran.push(request.command);

        return { output: outputs[request.command] ?? '', exitCode: 0, truncated: false, sandboxed: true };
      }
    },
    getSandboxSettings: () => ({ enabled: true, network: false }),
    rootOf: () => null
  };
  const runChecks = checkTools(deps)[0] as unknown as {
    invoke: (input: unknown, config: unknown) => Promise<{ content: string; artifact: { checkReport: { scope: string; rows: { id: string }[] } } }>;
  };
  const result = await runChecks.invoke({ id: 'call', name: 'run_checks', args: { changed: true }, type: 'tool_call' }, { configurable: { workspace } });
  assert.deepEqual(ran.slice(1).sort(), ["go test './pkg'", 'tc']);
  assert.match(String(result.content), /^Changed-files run, not a full verification: test narrowed to 1 changed packages\./);
  assert.equal(result.artifact.checkReport.scope, 'subset');
  assert.ok(result.artifact.checkReport.rows.some((row) => row.id.endsWith(':changed')));
});

test('a message repeated in many places is shown once with where it is', () => {
  const failures = [
    "src/a.ts(1,1): error TS2304: Cannot find name 'x'.",
    "src/b.ts(2,1): error TS2304: Cannot find name 'x'.",
    'src/c.ts(3,1): error TS1005: ; expected.',
    "src/d.ts(4,1): error TS2304: Cannot find name 'x'.",
    "src/e.ts(5,1): error TS2304: Cannot find name 'x'.",
    "src/f.ts(6,1): error TS2304: Cannot find name 'x'.",
    "src/g.ts(7,1): error TS2304: Cannot find name 'x'."
  ];
  assert.deepEqual(groupRepeated(failures), [
    "error TS2304: Cannot find name 'x'. (6 times: src/a.ts(1,1), src/b.ts(2,1), src/d.ts(4,1), src/e.ts(5,1) and 2 more)",
    'src/c.ts(3,1): error TS1005: ; expected.'
  ]);
  const many = Array.from({ length: 100 }, (_, i) => `src/f${i}.ts(1,1): error TS2304: Cannot find name 'x'.`).concat(
    'src/z.ts(9,9): error TS1005: ; expected.'
  );
  assert.deepEqual(parseFailures(many.join('\n')).length, 2);
});

test('a long check report gives each failed check a share, cut at a line break', () => {
  const long = (name: string) => [`--- ${name}: cmd`, ...Array.from({ length: 400 }, (_, i) => `${name} failure ${i}`)].join('\n');
  const out = formatChecks({ head: '2 of 2 checks failed', details: [long('lint'), long('test')] }, 4000);
  assert.ok(out.length < 4600);
  assert.match(out, /--- lint: cmd/);
  assert.match(out, /--- test: cmd/);
  assert.match(out, /more lines: run run_checks with only that check/);
  assert.equal(formatChecks({ head: 'ok', details: ['short'] }), 'ok\n\nshort');
});

test('the outline lists declarations by file and drops control flow', () => {
  const searchText = [
    'src/a.ts:1:export class Store {',
    'src/a.ts:4:  async load(id: string): Promise<void> {',
    '    if (ready) {',
    'src/a.ts:9:    if (ready) {',
    'src/b.py:3:def helper(x):'
  ].join('\n');
  assert.deepEqual(formatOutline(searchText), {
    text: ['src/a.ts', '     1  export class Store', '     4    async load(id: string): Promise<void>', '', 'src/b.py', '     3  def helper(x):'].join('\n'),
    declarations: 3
  });
});

test('code_outline outlines a folder through the workspace search', async () => {
  const workspace = dir();
  write(
    workspace,
    'src/store.ts',
    'export class Store {\n  load(id: string) {\n    if (id) {\n      return 1;\n    }\n  }\n}\n\nexport function makeStore() {\n  return new Store();\n}\n'
  );
  write(workspace, 'src/util.py', 'class Box:\n    def open(self):\n        pass\n');
  const outline = searchTools(localSearch(new SearchService())).find((tool) => tool.name === 'code_outline')!;
  const out = String(
    await (outline as unknown as { invoke: (input: unknown, config: unknown) => Promise<string> }).invoke({ path: 'src' }, { configurable: { workspace } })
  );
  assert.match(out, /src\/store\.ts\n {5}1 {2}export class Store\n {5}2 {4}load\(id: string\)\n {5}9 {2}export function makeStore\(\)/);
  assert.match(out, /src\/util\.py\n {5}1 {2}class Box:\n {5}2 {6}def open\(self\):/);
  assert.doesNotMatch(out, /if \(id\)/);
});
