import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOOLS, decide, summarize, describeMatrix, editedPath, effectOf, type Context } from '../../src/shared/policy';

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
  appGranted: false
};
const d = (tool: string, c: Partial<Context> = {}, chat: 'work' | 'code' = 'code') => decide(tool, chat, { ...base, ...c });

test('the matrix, as one snapshot', () => {
  assert.deepEqual(
    describeMatrix().map((r) => `${r.effect}: ${r.ask}/${r.edits}/${r.auto} plan ${r.plan}`),
    [
      'read: allow/allow/allow plan -',
      'internal: allow/allow/allow plan -',
      'web: allow/allow/allow plan -',
      'browser-act: allow/allow/allow plan deny',
      'screen-read: allow/allow/allow plan -',
      'computer-act: allow/allow/allow plan deny',
      'workspace-write: ask/depends/allow plan deny',
      'document-write: ask/allow/allow plan deny',
      'shell: depends/depends/allow plan depends',
      'process: allow/allow/allow plan deny',
      'repo-change: ask/ask/allow plan deny',
      'persist: ask/ask/allow plan -',
      'external: ask/ask/allow plan ask',
      'spend: ask/ask/ask plan deny'
    ]
  );
});

test('file edits: ask asks, edits asks only for sensitive files, auto allows', () => {
  assert.equal(d('write_file'), 'ask');
  assert.equal(d('write_file', { mode: 'edits' }), 'allow');
  assert.equal(d('write_file', { mode: 'edits', sensitivePath: true }), 'ask');
  assert.equal(d('write_file', { mode: 'auto', sensitivePath: true }), 'allow');
});

test('shell: allowlist only in ask, sandbox rules in edits, auto allows', () => {
  assert.equal(d('bash'), 'ask');
  assert.equal(d('bash', { allowlisted: true }), 'allow');
  assert.equal(d('bash', { allowlisted: true, sandboxOn: false }), 'ask');
  assert.equal(d('bash', { mode: 'edits' }), 'allow');
  assert.equal(d('bash', { mode: 'edits', network: true }), 'ask');
  assert.equal(d('bash', { mode: 'edits', unsandboxed: true }), 'ask');
  assert.equal(d('bash', { mode: 'edits', sandboxOn: false }), 'ask');
  assert.equal(d('bash', { mode: 'auto', unsandboxed: true }), 'allow');
  assert.equal(d('bash_kill'), 'allow');
});

test('plan mode refuses changes and lets read-only bash through', () => {
  for (const mode of ['ask', 'edits', 'auto'] as const) {
    assert.equal(d('write_file', { mode, planning: true }), 'deny');
    assert.equal(d('git_commit', { mode, planning: true }), 'deny');
    assert.equal(d('bash_start', { mode, planning: true, readOnly: false }), 'deny');
    assert.equal(d('bash', { mode, planning: true, readOnly: true }), d('bash', { mode, readOnly: true }));
    assert.equal(d('bash', { mode, planning: true, readOnly: true, unsandboxed: true }), 'deny');
    assert.equal(d('browser_click', { mode, planning: true }), 'deny');
    assert.equal(d('slack_post', { mode, planning: true }), 'ask');
    assert.equal(d('bash', { mode, planning: true, readOnly: false }), 'deny');
    assert.equal(d('read_file', { mode, planning: true }), 'allow');
  }

  assert.equal(d('bash', { mode: 'auto', planning: true, readOnly: true }), 'allow');
});

test('MCP and unknown tools ask except in auto; memory asks except in auto', () => {
  assert.equal(effectOf('slack_post'), 'external');
  assert.equal(d('slack_post', { mode: 'edits' }), 'ask');
  assert.equal(d('slack_post', { mode: 'auto' }), 'allow');
  assert.equal(d('memory_save', { mode: 'edits' }), 'ask');
});

test('code tools are not offered to a work chat', () => {
  assert.equal(d('git_commit', {}, 'work'), 'deny');
  assert.equal(d('search', {}, 'work'), 'deny');
  assert.equal(d('ast_search', {}, 'work'), 'deny');
  assert.equal(d('ast_search', { planning: true }, 'code'), 'allow');
  assert.equal(d('write_file', {}, 'work'), 'ask');
});

test('every tool the app registers has an entry in the table', () => {
  const files = [
    'agent/tools/artifact-tools',
    'agent/tools/office-tools',
    'agent/tools/ask-tools',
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
  for (const f of files) {
    const src = readFileSync(join(process.cwd(), 'src/main', `${f}.ts`), 'utf8');
    for (const m of src.matchAll(/\bname: '([a-z][a-z0-9]*(?:_[a-z0-9]+)*)',\s*\n?\s*description/g)) {
      if (!TOOLS[m[1]]) {
        missing.push(`${f}: ${m[1]}`);
      }
    }
  }

  assert.deepEqual(missing, []);
});

test('browser actions run without asking in all modes', () => {
  assert.equal(d('browser_click'), 'allow');
  assert.equal(d('browser_type', { mode: 'edits' }), 'allow');
  assert.equal(d('browser_click', { mode: 'auto' }), 'allow');
  assert.equal(d('browser_navigate'), 'allow');
});

test('the picker summary follows the table', () => {
  const by = (mode: 'ask' | 'edits' | 'auto') => Object.fromEntries(summarize(mode).map((r) => [r.label, r.status]));
  assert.equal(by('ask')['Editing workspace files'], 'asks');
  assert.equal(by('edits')['Editing workspace files'], 'mixed');
  assert.equal(by('edits')['Running commands'], 'mixed');
  assert.equal(by('edits')['Clicking and typing on web pages'], 'runs');
  assert.ok(Object.values(by('auto')).every((v) => v === 'runs'));
});

test('the table says which argument names the file an edit changes', () => {
  assert.equal(editedPath('write_file', { file_path: '/a.ts' }), '/a.ts');
  assert.equal(editedPath('multi_edit', { path: 'a.ts', edits: [] }), 'a.ts');
  assert.equal(editedPath('multi_edit', { path: 3 }), undefined);
  assert.equal(editedPath('read_file', { file_path: '/a.ts' }), undefined);
  assert.equal(editedPath('toString', {}), undefined);
  for (const [name, t] of Object.entries(TOOLS)) {
    assert.equal(t.effect === 'workspace-write', t.category === 'edit', `${name}: every tool that edits a file says so`);
    if (t.category === 'edit') {
      assert.ok(t.pathArg, `${name} names its path argument`);
    }
  }
});

test('every tool named after a kind of artifact counts as one, and nothing else does', () => {
  const named = Object.keys(TOOLS).filter((n) => /^(artifact|a2ui|flow|html|office|pptx|xlsx)_/.test(n));
  assert.deepEqual(
    Object.keys(TOOLS)
      .filter((n) => TOOLS[n].category === 'artifact')
      .sort(),
    named.sort()
  );
});
