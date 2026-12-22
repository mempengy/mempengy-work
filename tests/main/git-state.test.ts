import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitChanges, gitState, parseHeader, parseStatus } from '../../src/main/git-state';

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'git-state-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString();
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.com');
  g('config', 'user.name', 'T');
  g('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.ts'), 'one\ntwo\n');
  writeFileSync(join(dir, 'gone.ts'), 'bye\n');
  g('add', '.');
  g('commit', '-q', '-m', 'first');

  return { dir, g };
}

test('the status header gives branch, upstream and distance', () => {
  assert.deepEqual(parseHeader('main...origin/main [ahead 2, behind 1]'), { branch: 'main', detached: false, upstream: 'origin/main', ahead: 2, behind: 1 });
  assert.deepEqual(parseHeader('feature/x'), { branch: 'feature/x', detached: false, upstream: null, ahead: 0, behind: 0 });
  assert.equal(parseHeader('HEAD (no branch)').detached, true);
  assert.equal(parseHeader('No commits yet on main').branch, 'main');
  assert.deepEqual(
    parseStatus('## main\0 M a.ts\0R  new.ts\0old.ts\0?? b.ts\0').entries.map((e) => e.path),
    ['a.ts', 'new.ts', 'b.ts']
  );
});

test('state counts staged, unstaged and untracked files, and is null outside a repository', async () => {
  const { dir, g } = repo();
  assert.deepEqual(await gitState(dir), {
    worktree: false,
    branch: 'main',
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: 0,
    unstaged: 0,
    untracked: 0
  });
  writeFileSync(join(dir, 'a.ts'), 'one\nTWO\n');
  writeFileSync(join(dir, 'staged.ts'), 'x\n');
  g('add', 'staged.ts');
  writeFileSync(join(dir, 'new.ts'), 'n\n');
  const s = await gitState(dir);
  assert.equal(s?.staged, 1);
  assert.equal(s?.unstaged, 1);
  assert.equal(s?.untracked, 1);
  assert.equal(await gitState(mkdtempSync(join(tmpdir(), 'plain-'))), null);
});

test('changes are every uncommitted file against HEAD, with new folders expanded and binaries left out', async () => {
  const { dir } = repo();
  writeFileSync(join(dir, 'a.ts'), 'one\nTWO\n');
  rmSync(join(dir, 'gone.ts'));
  mkdirSync(join(dir, 'pkg'));
  writeFileSync(join(dir, 'pkg/n.ts'), 'new\n');
  writeFileSync(join(dir, 'img.bin'), Buffer.from([0, 1, 2, 0]));
  const c = await gitChanges(dir);
  assert.deepEqual(
    c.map((x) => [x.path, x.status]),
    [
      ['a.ts', 'M'],
      ['gone.ts', 'D'],
      ['pkg/n.ts', 'A']
    ]
  );
  assert.deepEqual([c[0].before, c[0].after], ['one\ntwo\n', 'one\nTWO\n']);
  assert.equal(c[1].after, '');
  assert.equal(c[2].before, '');
});

test('a linked worktree is recognised, the main checkout is not', async () => {
  const { dir, g } = repo();
  const wt = join(mkdtempSync(join(tmpdir(), 'git-wt-')), 'w');
  g('worktree', 'add', '-q', '-b', 'side', wt);
  assert.equal((await gitState(dir))?.worktree, false);
  const s = await gitState(wt);
  assert.equal(s?.worktree, true);
  assert.equal(s?.branch, 'side');
});
