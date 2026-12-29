import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createClients } from '@mempengy/core/container/runtime/data';
import { gitEnvironment, setCommandEnvironment } from '@mempengy/core/container/runtime/git';
import { SavedWorkKeeper } from '@mempengy/core/container/runtime/saved-work';
import { ControlSession } from '@mempengy/core/container/runtime/session';
import { startControl } from '../support/container-control';

const HOST = 'git.example.test';
const REPOSITORY = `https://${HOST}/team/app.git`;

const git = (folder: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Person', '-c', 'user.email=person@example.test', ...args], { cwd: folder, encoding: 'utf8' });

/** Everything about a repository that a person would notice. */
function stateOf(folder: string) {
  return {
    head: git(folder, 'rev-parse', 'HEAD'),
    branch: git(folder, 'symbolic-ref', '--short', 'HEAD'),
    branches: git(folder, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'),
    staged: git(folder, 'diff', '--cached', '--name-status'),
    unstaged: git(folder, 'diff', '--name-status'),
    untracked: git(folder, 'ls-files', '--others', '--exclude-standard'),
    stash: git(folder, 'stash', 'list', '--format=%H %gs')
  };
}

async function setUp(context: { after(hook: () => unknown): void }) {
  const control = await startControl();
  context.after(() => control.close());
  control.createRepository(HOST, 'team/app.git', { 'readme.md': 'hello\n', 'gone.txt': 'to be removed\n', 'moved.txt': 'a file that is renamed\n' });
  const container = async () => {
    const session = await ControlSession.join(control.url, control.startContainer('ada'), 'test');
    setCommandEnvironment(gitEnvironment(session, [HOST]));
    const root = mkdtempSync(join(tmpdir(), 'workspace-'));
    const keeper = new SavedWorkKeeper(session, createClients(session).container, mkdtempSync(join(tmpdir(), 'scratch-')));
    context.after(() => rmSync(root, { recursive: true, force: true }));

    return { keeper, folder: join(root, 'app'), copy: { projectId: 'p1', folder: join(root, 'app'), remoteUrl: REPOSITORY } };
  };

  return { control, container };
}

/** Unpushed work of every kind: two branches, stash, staged, unstaged, new, renamed and removed files, a mode, a link, a nested repository. */
function makeUnsavedWork(folder: string) {
  git(folder, 'checkout', '-q', '-b', 'side');
  writeFileSync(join(folder, 'side.txt'), 'side\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-qm', 'on the side branch');
  git(folder, 'checkout', '-q', 'main');
  writeFileSync(join(folder, 'committed.txt'), 'not pushed\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-qm', 'not pushed');
  writeFileSync(join(folder, 'readme.md'), 'stashed\n');
  git(folder, 'stash', 'push', '-qm', 'set aside');
  writeFileSync(join(folder, 'readme.md'), 'staged\n');
  git(folder, 'add', 'readme.md');
  writeFileSync(join(folder, 'readme.md'), 'staged, then edited\n');
  git(folder, 'mv', 'moved.txt', 'renamed.txt');
  rmSync(join(folder, 'gone.txt'));
  writeFileSync(join(folder, 'run.sh'), '#!/bin/sh\n');
  chmodSync(join(folder, 'run.sh'), 0o755);
  symlinkSync('readme.md', join(folder, 'link'));
  mkdirSync(join(folder, 'inner'));
  git(join(folder, 'inner'), 'init', '-q', '-b', 'main');
  writeFileSync(join(folder, 'inner', 'own.txt'), 'inner\n');
  git(join(folder, 'inner'), 'add', '.');
  git(join(folder, 'inner'), 'commit', '-qm', 'inner work');
}

test('saved work comes back whole in the next container, and saving leaves the repository as it was', async (context) => {
  const { control, container } = await setUp(context);
  const first = await container();
  await first.keeper.open(first.copy);
  assert.equal(git(first.folder, 'config', '--get', 'remote.origin.url').trim(), REPOSITORY);
  assert.ok(control.log.git.length > 0, 'the clone went through the control plane');

  await first.keeper.saveAll();
  assert.equal(control.saved.get('ada/p1')?.length ?? 0, 0, 'a clean clone has nothing to save');

  makeUnsavedWork(first.folder);
  const before = stateOf(first.folder);
  const indexBefore = readFileSync(join(first.folder, '.git', 'index'));
  const refsBefore = git(first.folder, 'for-each-ref');
  assert.deepEqual(await first.keeper.saveAll(), []);
  assert.deepEqual(readFileSync(join(first.folder, '.git', 'index')), indexBefore);
  assert.equal(git(first.folder, 'for-each-ref'), refsBefore);
  assert.equal(control.saved.get('ada/p1')?.length, 2, 'the folder and the repository inside it');

  const partsBefore = control.parts.size;
  await first.keeper.saveAll();
  assert.equal(control.parts.size, partsBefore, 'nothing changed, so nothing was uploaded');

  const second = await container();
  assert.deepEqual(await second.keeper.open(second.copy), []);
  assert.deepEqual(stateOf(second.folder), before);
  assert.equal(readFileSync(join(second.folder, 'readme.md'), 'utf8'), 'staged, then edited\n');
  assert.ok(statSync(join(second.folder, 'run.sh')).mode & 0o100);
  assert.ok(lstatSync(join(second.folder, 'link')).isSymbolicLink());
  assert.equal(readlinkSync(join(second.folder, 'link')), 'readme.md');
  assert.ok(!existsSync(join(second.folder, 'gone.txt')));
  assert.equal(readFileSync(join(second.folder, 'inner', 'own.txt'), 'utf8'), 'inner\n');
});

test('a merge that stopped on conflicts is saved with its files as they are', async (context) => {
  const { container } = await setUp(context);
  const first = await container();
  await first.keeper.open(first.copy);
  git(first.folder, 'checkout', '-q', '-b', 'other');
  writeFileSync(join(first.folder, 'readme.md'), 'theirs\n');
  git(first.folder, 'commit', '-qam', 'theirs');
  git(first.folder, 'checkout', '-q', 'main');
  writeFileSync(join(first.folder, 'readme.md'), 'ours\n');
  git(first.folder, 'commit', '-qam', 'ours');
  assert.throws(() => git(first.folder, 'merge', '-q', 'other'));
  const conflicted = readFileSync(join(first.folder, 'readme.md'), 'utf8');
  assert.deepEqual(await first.keeper.saveAll(), []);

  const second = await container();
  await second.keeper.open(second.copy);
  assert.equal(readFileSync(join(second.folder, 'readme.md'), 'utf8'), conflicted);
});

test('work that is over the limit is not saved and the person is told why; pushed work is cleared', async (context) => {
  const { control, container } = await setUp(context);
  const { keeper, folder, copy } = await container();
  await keeper.open(copy);
  writeFileSync(join(folder, 'small.txt'), 'small\n');
  await keeper.saveAll();
  assert.equal(control.saved.get('ada/p1')?.length, 1);

  control.refuse('over_limit', 1, (path) => path.includes('/saved-work/'));
  writeFileSync(join(folder, 'small.txt'), 'changed\n');
  const [message] = await keeper.saveAll();
  assert.match(message, /was not saved/);
  assert.deepEqual(keeper.unsavedProjects, ['p1']);

  git(folder, 'add', '.');
  git(folder, 'commit', '-qm', 'done');
  // Not the synchronous helper: the server it pushes to is in this process.
  await promisify(execFile)('git', ['push', '-q', 'origin', 'main'], { cwd: folder });
  assert.deepEqual(await keeper.saveAll(), []);
  assert.equal(control.saved.get('ada/p1')?.length, 0);
});

test('a rewritten remote history leaves the changed files on a branch of their own', async (context) => {
  const { control, container } = await setUp(context);
  const first = await container();
  await first.keeper.open(first.copy);
  writeFileSync(join(first.folder, 'local.txt'), 'committed\n');
  git(first.folder, 'add', '.');
  git(first.folder, 'commit', '-qm', 'local');
  writeFileSync(join(first.folder, 'readme.md'), 'edited\n');
  await first.keeper.saveAll();

  // Someone replaces the history: the commit the work was made on is gone.
  const bare = join(control.directory, 'git', HOST, 'team', 'app.git');
  const tree = git(bare, 'rev-parse', 'main^{tree}').trim();
  const orphan = git(bare, 'commit-tree', tree, '-m', 'rewritten').trim();
  git(bare, 'update-ref', 'refs/heads/main', orphan);
  git(bare, 'reflog', 'expire', '--expire=now', '--all');
  git(bare, 'gc', '-q', '--prune=now');

  const second = await container();
  const [told] = await second.keeper.open(second.copy);
  assert.match(told, /history changed/);
  assert.match(git(second.folder, 'symbolic-ref', '--short', 'HEAD'), /^pengy\/saved-/);
  assert.equal(readFileSync(join(second.folder, 'readme.md'), 'utf8'), 'edited\n');
  assert.equal(readFileSync(join(second.folder, 'local.txt'), 'utf8'), 'committed\n');
});

test('a clone that was cut off is not taken for a whole one', async (context) => {
  const { control, container } = await setUp(context);
  const { keeper, folder, copy } = await container();
  control.refuse('not_allowed', 1, (path) => path.includes('git-upload-pack'));
  await assert.rejects(keeper.open(copy));
  assert.ok(!existsSync(join(folder, '.git')));
  await keeper.open(copy);
  assert.equal(readFileSync(join(folder, 'readme.md'), 'utf8'), 'hello\n');
});
