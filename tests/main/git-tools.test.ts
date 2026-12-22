import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitTools } from '../../src/main/agent/tools/git-tools';
import { toolsForMode } from '../../src/main/agent/modes';

type InvokableTool = { name: string; invoke: (input: unknown, config: unknown) => Promise<string> };
const tools = Object.fromEntries((gitTools() as unknown as InvokableTool[]).map((tool) => [tool.name, tool]));
const call = (name: string, input: unknown, dir: string) => tools[name].invoke(input, { configurable: { workspace: dir } });

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'git-tools-'));
  const git = (...gitArgs: string[]) => execFileSync('git', gitArgs, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'Tester');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.ts'), 'one\ntwo\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first commit');
  writeFileSync(join(dir, 'a.ts'), 'one\nTWO\n');

  return { dir, g: git };
}

test('status, diff, log, show and blame read the repository', async () => {
  const { dir } = repo();
  assert.match(await call('git_status', {}, dir), /## main\n M a\.ts/);
  assert.match(await call('git_diff', {}, dir), /-two\n\+TWO/);
  assert.match(await call('git_diff', { stat: true, path: '/a.ts' }, dir), /a\.ts \| 2/);
  assert.match(await call('git_log', {}, dir), /first commit/);
  assert.match(await call('git_show', { rev: 'HEAD', stat: true }, dir), /first commit[\s\S]*a\.ts/);
  assert.match(await call('git_blame', { path: 'a.ts', start: 1, end: 1 }, dir), /Tester.*one/);
});

test('a revision or path that looks like an option is refused', async () => {
  const { dir } = repo();
  assert.match(await call('git_diff', { base: '--output=/tmp/pwned' }, dir), /^Error:/);
  assert.match(await call('git_show', { rev: '-p' }, dir), /^Error:/);
  assert.match(await call('git_log', { rev: '--all --exec=x' }, dir), /^Error:/);
  assert.match(await call('git_diff', { path: '../outside' }, dir), /^Error: .*outside the workspace/);
});

test('a repository cannot run programs through its own config while being read', async () => {
  const { dir, g } = repo();
  const marker = join(dir, 'ran');
  writeFileSync(join(dir, '.gitattributes'), '*.ts diff=evil\n');
  g('config', 'diff.evil.textconv', `touch ${marker}; cat`);
  g('config', 'diff.external', `touch ${marker}; true`);
  g('config', 'core.fsmonitor', `touch ${marker}; true`);
  await call('git_diff', {}, dir);
  await call('git_status', {}, dir);
  assert.equal(existsSync(marker), false);
});

test('a folder that is not a repository gets a plain message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'not-git-'));
  assert.match(await call('git_status', {}, dir), /not a git repository/);
});

test('only code chats get the git tools', () => {
  const all = Object.keys(tools).map((name) => ({ name }));
  assert.equal(toolsForMode('work', all).length, 0);
  assert.equal(toolsForMode('code', all).length, 5);
});

test('git_diff skips lockfiles by default unless named in path', async () => {
  const { dir, g } = repo();
  writeFileSync(join(dir, 'package-lock.json'), '{"v":1}\n');
  g('add', 'package-lock.json');
  g('commit', '-q', '-m', 'add lock');
  writeFileSync(join(dir, 'package-lock.json'), '{"v":2}\n');
  const whole = await call('git_diff', {}, dir);
  assert.match(whole, /a\.ts/);
  assert.doesNotMatch(whole, /package-lock\.json/);
  const explicit = await call('git_diff', { path: 'package-lock.json' }, dir);
  assert.match(explicit, /package-lock\.json/);
});
