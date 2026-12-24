import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { summarize } from '../../src/shared/policy-summary';
import { TOOLS, decide, describeMatrix, editedPath, effectOf, type Context } from '../../src/shared/policy';

const base: Context = {
  mode: 'ask',
  planning: false,
  sandboxOn: true,
  network: false,
  unsandboxed: false,
  sensitivePath: false,
  readOnly: false,
  allowlisted: false,
  destructive: false,
  appGranted: false,
  needsComputerAccess: false
};
const decideFor = (tool: string, overrides: Partial<Context> = {}, chat: 'work' | 'code' = 'code') => decide(tool, chat, { ...base, ...overrides });

test('the matrix, as one snapshot', () => {
  assert.deepEqual(
    describeMatrix().map((row) => `${row.effect}: ${row.ask}/${row.edits}/${row.auto} plan ${row.plan}`),
    [
      'read: allow/allow/allow plan -',
      'internal: allow/allow/allow plan -',
      'web: allow/allow/allow plan -',
      'browser-act: allow/allow/allow plan deny',
      'screen-read: allow/allow/allow plan -',
      'computer-act: allow/allow/allow plan deny',
      'computer-access: depends/depends/depends plan -',
      'workspace-write: ask/depends/allow plan deny',
      'document-write: ask/allow/allow plan deny',
      'shell: depends/depends/allow plan depends',
      'process: allow/allow/allow plan deny',
      'repo-change: ask/ask/allow plan deny',
      'persist: ask/ask/allow plan -',
      'customize: ask/ask/allow plan deny',
      'install: ask/ask/ask plan deny',
      'external: ask/ask/allow plan ask',
      'spend: ask/ask/ask plan deny'
    ]
  );
});

test('file edits: ask asks, edits asks only for sensitive files, auto allows', () => {
  assert.equal(decideFor('write_file'), 'ask');
  assert.equal(decideFor('write_file', { mode: 'edits' }), 'allow');
  assert.equal(decideFor('write_file', { mode: 'edits', sensitivePath: true }), 'ask');
  assert.equal(decideFor('write_file', { mode: 'auto', sensitivePath: true }), 'allow');
});

test('shell: allowlist only in ask, sandbox rules in edits, auto allows', () => {
  assert.equal(decideFor('bash'), 'ask');
  assert.equal(decideFor('bash', { allowlisted: true }), 'allow');
  assert.equal(decideFor('bash', { allowlisted: true, sandboxOn: false }), 'ask');
  assert.equal(decideFor('bash', { mode: 'edits' }), 'allow');
  assert.equal(decideFor('bash', { mode: 'edits', network: true }), 'ask');
  assert.equal(decideFor('bash', { mode: 'edits', unsandboxed: true }), 'ask');
  assert.equal(decideFor('bash', { mode: 'edits', sandboxOn: false }), 'ask');
  assert.equal(decideFor('bash', { mode: 'auto', unsandboxed: true }), 'allow');
  assert.equal(decideFor('bash_kill'), 'allow');
});

test('plan mode refuses changes and lets read-only bash through', () => {
  for (const mode of ['ask', 'edits', 'auto'] as const) {
    assert.equal(decideFor('write_file', { mode, planning: true }), 'deny');
    assert.equal(decideFor('git_commit', { mode, planning: true }), 'deny');
    assert.equal(decideFor('bash_start', { mode, planning: true, readOnly: false }), 'deny');
    assert.equal(decideFor('bash', { mode, planning: true, readOnly: true }), decideFor('bash', { mode, readOnly: true }));
    assert.equal(decideFor('bash', { mode, planning: true, readOnly: true, unsandboxed: true }), 'deny');
    assert.equal(decideFor('browser_click', { mode, planning: true }), 'deny');
    assert.equal(decideFor('slack_post', { mode, planning: true }), 'ask');
    assert.equal(decideFor('bash', { mode, planning: true, readOnly: false }), 'deny');
    assert.equal(decideFor('read_file', { mode, planning: true }), 'allow');
  }

  assert.equal(decideFor('bash', { mode: 'auto', planning: true, readOnly: true }), 'allow');
});

test('MCP and unknown tools ask except in auto; memory asks except in auto', () => {
  assert.equal(effectOf('slack_post'), 'external');
  assert.equal(decideFor('slack_post', { mode: 'edits' }), 'ask');
  assert.equal(decideFor('slack_post', { mode: 'auto' }), 'allow');
  assert.equal(decideFor('memory_save', { mode: 'edits' }), 'ask');
});

test('code tools are not offered to a work chat', () => {
  assert.equal(decideFor('git_commit', {}, 'work'), 'deny');
  assert.equal(decideFor('search', {}, 'work'), 'deny');
  assert.equal(decideFor('ast_search', {}, 'work'), 'deny');
  assert.equal(decideFor('ast_search', { planning: true }, 'code'), 'allow');
  assert.equal(decideFor('write_file', {}, 'work'), 'ask');
});

test('every tool the app registers has an entry in the table', () => {
  const files = [
    'agent/tools/artifact-tools',
    'agent/tools/office-tools',
    'agent/tools/ask-tools',
    'agent/tools/chat-tools',
    'agent/tools/doc-tools',
    'agent/tools/edit-tools',
    'agent/tools/git-tools',
    'agent/tools/instruction-tools',
    'agent/tools/job-tools',
    'agent/tools/lsp-tools',
    'agent/plan-mode',
    'agent/tool-groups',
    'agent/tools/search-tools',
    'agent/tools/shell-tools',
    'agent/tools/check-tools',
    'agent/tools/web-tools',
    'workers/tools',
    'huddle/tools',
    'browser/tools',
    'memory'
  ];
  const missing: string[] = [];
  for (const file of files) {
    const src = readFileSync(join(process.cwd(), 'src/main', `${file}.ts`), 'utf8');
    for (const match of src.matchAll(/\bname: '([a-z][a-z0-9]*(?:_[a-z0-9]+)*)',\s*\n?\s*description/g)) {
      if (!TOOLS[match[1]]) {
        missing.push(`${file}: ${match[1]}`);
      }
    }
  }

  assert.deepEqual(missing, []);
});

test('browser actions run without asking in all modes', () => {
  assert.equal(decideFor('browser_click'), 'allow');
  assert.equal(decideFor('browser_type', { mode: 'edits' }), 'allow');
  assert.equal(decideFor('browser_click', { mode: 'auto' }), 'allow');
  assert.equal(decideFor('browser_navigate'), 'allow');
});

test('the picker summary follows the table', () => {
  const by = (mode: 'ask' | 'edits' | 'auto') => Object.fromEntries(summarize(mode).map((row) => [row.label, row.status]));
  assert.equal(by('ask')['Editing workspace files'], 'asks');
  assert.equal(by('edits')['Editing workspace files'], 'mixed');
  assert.equal(by('edits')['Running commands'], 'mixed');
  assert.equal(by('edits')['Clicking and typing on web pages'], 'runs');
  const asking = Object.entries(by('auto')).filter(([, value]) => value !== 'runs');
  assert.deepEqual(asking, [['Installing and removing skills, plugins and connectors', 'asks']]);
});

test('the table says which argument names the file an edit changes', () => {
  assert.equal(editedPath('write_file', { file_path: '/a.ts' }), '/a.ts');
  assert.equal(editedPath('multi_edit', { path: 'a.ts', edits: [] }), 'a.ts');
  assert.equal(editedPath('multi_edit', { path: 3 }), undefined);
  assert.equal(editedPath('read_file', { file_path: '/a.ts' }), undefined);
  assert.equal(editedPath('toString', {}), undefined);
  for (const [name, entry] of Object.entries(TOOLS)) {
    assert.equal(entry.effect === 'workspace-write', entry.category === 'edit', `${name}: every tool that edits a file says so`);
    if (entry.category === 'edit') {
      assert.ok(entry.pathArg, `${name} names its path argument`);
    }
  }
});

test('every tool named after a kind of artifact counts as one, and nothing else does', () => {
  const named = Object.keys(TOOLS).filter((toolName) => /^(artifact|a2ui|flow|html|office|pptx|xlsx)_/.test(toolName));
  assert.deepEqual(
    Object.keys(TOOLS)
      .filter((toolName) => TOOLS[toolName].category === 'artifact')
      .sort(),
    named.sort()
  );
});

test('skills, plugins and connectors: reading runs, switching asks except in auto, installing and removing always ask', () => {
  assert.equal(decideFor('extensions_list', { mode: 'ask', planning: true }), 'allow');
  for (const mode of ['ask', 'edits'] as const) {
    assert.equal(decideFor('skill_create', { mode }), 'ask');
  }

  assert.equal(decideFor('skill_create', { mode: 'auto' }), 'allow');
  for (const mode of ['ask', 'edits', 'auto'] as const) {
    assert.equal(decideFor('plugin_add', { mode }, 'work'), 'ask');
    assert.equal(decideFor('plugin_add', { mode, planning: true }), 'deny');
    assert.equal(decideFor('plugin_set', { mode, planning: true }), 'deny');
  }
});
