import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const toolsFolder = 'packages/core/src/agent/tools';

/**
 * A tool reaches the machine only through the workspace (`packages/core/src/workspace`), so it works the same whether the folder
 * is on this machine or on a compute runtime. These imports tie a tool to the machine it runs on.
 */
const MACHINE_IMPORTS = [
  { name: 'the file system', pattern: /from\s+'(?:node:)?fs(?:\/promises)?'/ },
  {
    name: 'the folder readers',
    pattern: /from\s+'(?:\.\.?\/)+(?:repo-map|git-state|change-tracker|checks\/detect|checks\/java|diagnostics\/plan|workspace-path|file-stamps)'/
  },
  { name: 'child processes', pattern: /from\s+'(?:node:)?child_process'/ },
  { name: 'the sandbox manager', pattern: /import[^;]*\bSandboxManager\b[^;]*from/ },
  { name: 'the job manager', pattern: /import[^;]*\bJobManager\b[^;]*from/ },
  { name: 'the search service', pattern: /import[^;]*\bSearchService\b[^;]*from/ }
];

/**
 * Tools that still read the machine directly. The list may only shrink: a tool converted to the workspace comes off it, and the test
 * fails while it stays on, so the debt cannot hide.
 */
const NOT_YET_CONVERTED: Record<string, string[]> = {};

/** Loop-side files outside the tools that used to read the folder themselves, and now ask the workspace. */
const LOOP_FILES = [
  'packages/core/src/agent/scoped-instructions.ts',
  'packages/core/src/agent/prompt-context.ts',
  'packages/core/src/agent/read-dedup.ts',
  'packages/core/src/agent/file-path-normalizer.ts',
  'packages/core/src/agent/diagnostics-middleware.ts',
  'packages/core/src/agent/delegation-gate.ts',
  'packages/core/src/agent/edit-windows.ts',
  'packages/core/src/checks/run.ts',
  'packages/core/src/workspace-files.ts',
  'packages/core/src/file-search.ts'
];

const toolFiles = () => [
  ...readdirSync(join(root, toolsFolder))
    .filter((file) => file.endsWith('.ts'))
    .map((file) => `${toolsFolder}/${file}`),
  ...LOOP_FILES
];

const found = (file: string): string[] => {
  const source = readFileSync(join(root, file), 'utf8');

  return MACHINE_IMPORTS.filter(({ pattern }) => pattern.test(source)).map(({ name }) => name);
};

test('a tool reaches files, commands, jobs and search only through the workspace', () => {
  const unlisted = toolFiles()
    .map((file) => ({ file, extra: found(file).filter((name) => !(NOT_YET_CONVERTED[file] ?? []).includes(name)) }))
    .filter(({ extra }) => extra.length)
    .map(({ file, extra }) => `${file}: ${extra.join(', ')}`);

  assert.deepEqual(unlisted, []);
});

test('a tool that no longer touches the machine is taken off the list of those not yet converted', () => {
  const stale = Object.entries(NOT_YET_CONVERTED).flatMap(([file, names]) =>
    names.filter((name) => !found(file).includes(name)).map((name) => `${file}: ${name}`)
  );

  assert.deepEqual(stale, []);
});
