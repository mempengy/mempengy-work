import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitWriteTools } from '../../src/main/agent/tools/git-tools';
import { interruptFor } from '../../src/main/agent/permissions';
import { toolsForMode } from '../../src/main/agent/modes';

type InvokableTool = { name: string; invoke: (input: unknown, config: unknown) => Promise<string> };
const tools = Object.fromEntries((gitWriteTools() as unknown as InvokableTool[]).map((tool) => [tool.name, tool]));
const call = (name: string, input: unknown, dir: string) => tools[name].invoke(input, { configurable: { workspace: dir } });

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'git-write-'));
  const git = (...gitArgs: string[]) => execFileSync('git', gitArgs, { cwd: dir, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'Tester');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.ts'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');

  return { dir, g: git };
}

test('stage, commit and branch change the repository', async () => {
  const { dir, g } = repo();
  writeFileSync(join(dir, 'a.ts'), 'two\n');
  writeFileSync(join(dir, 'b.ts'), 'new\n');
  assert.match(await call('git_commit', { message: 'nothing staged' }, dir), /Nothing is staged/);
  assert.match(await call('git_add', { paths: ['/a.ts'] }, dir), /Staged: a\.ts/);
  assert.match(await call('git_commit', { message: 'change a' }, dir), /change a/);
  assert.equal(g('log', '-1', '--format=%s').trim(), 'change a');
  assert.match(g('status', '--porcelain'), /\?\? b\.ts/, 'the untracked file was not committed');
  assert.match(await call('git_switch', { branch: 'feature/x', create: true }, dir), /feature\/x/);
  assert.equal(g('branch', '--show-current').trim(), 'feature/x');
  await call('git_switch', { branch: 'main' }, dir);
  assert.equal(g('branch', '--show-current').trim(), 'main');
});

test('paths outside the project, .git, and odd branch names are refused', async () => {
  const { dir } = repo();
  assert.match(await call('git_add', { paths: ['../x'] }, dir), /outside the workspace/);
  assert.match(await call('git_add', { paths: ['.git/config'] }, dir), /inside \.git/);
  for (const branch of ['--orphan', '-c', 'a..b', 'x y', 'a/', 'x.lock']) {
    assert.match(await call('git_switch', { branch, create: true }, dir), /Error/, branch);
  }
});

test('a repository hook does not run when the agent commits', async () => {
  const { dir } = repo();
  const hook = join(dir, '.git/hooks/pre-commit');
  writeFileSync(hook, `#!/bin/sh\ntouch "${join(dir, 'HOOK_RAN')}"\nexit 1\n`);
  chmodSync(hook, 0o755);
  writeFileSync(join(dir, 'a.ts'), 'three\n');
  const out = await call('git_commit', { message: 'x', all: true }, dir);
  assert.ok(!existsSync(join(dir, 'HOOK_RAN')), out);
});

test('they wait for approval in ask and edits mode, not auto, and only code chats get them', () => {
  for (const mode of ['ask', 'edits'] as const) {
    for (const toolName of ['git_add', 'git_commit', 'git_switch']) {
      assert.ok(interruptFor(mode)[toolName], `${mode} ${toolName}`);
    }
  }

  for (const toolName of ['git_add', 'git_commit', 'git_switch']) {
    assert.equal(interruptFor('auto')[toolName], undefined, `auto ${toolName}`);
  }

  const all = gitWriteTools();
  assert.equal(toolsForMode('code', all).length, 3);
  assert.equal(toolsForMode('work', all).length, 0);
});
