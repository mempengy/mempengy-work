import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createClients } from '@mempengy/core/container/runtime/data';
import { gitEnvironment, setCommandEnvironment } from '@mempengy/core/container/runtime/git';
import { ContainerProjects } from '@mempengy/core/container/runtime/projects';
import { SavedWorkKeeper } from '@mempengy/core/container/runtime/saved-work';
import { SAVE_LIMITS } from '@mempengy/core/container/runtime/saved-work/snapshot';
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
  const container = async (limits = SAVE_LIMITS) => {
    const session = await ControlSession.join(control.url, control.startContainer('ada'), 'test');
    setCommandEnvironment(gitEnvironment(session, [HOST]));
    const root = mkdtempSync(join(tmpdir(), 'workspace-'));
    const keeper = new SavedWorkKeeper(session, createClients(session).container, mkdtempSync(join(tmpdir(), 'scratch-')), limits);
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

test('a restore that broke once is done again whole, and the saved work is never taken for gone', async (context) => {
  const { control, container } = await setUp(context);
  const first = await container();
  await first.keeper.open(first.copy);
  writeFileSync(join(first.folder, 'only-copy.txt'), 'precious\n');
  await first.keeper.saveAll();

  const second = await container();
  control.refuse('not_allowed', 1, (path) => path.includes('/saved-work/'));
  await assert.rejects(second.keeper.open(second.copy));
  assert.ok(!existsSync(second.folder), 'nothing that could be taken for a whole copy is left');
  await second.keeper.saveAll();
  assert.equal(control.saved.get('ada/p1')?.length, 1);

  await second.keeper.open(second.copy);
  assert.equal(readFileSync(join(second.folder, 'only-copy.txt'), 'utf8'), 'precious\n');
  await second.keeper.saveAll();
  assert.equal(control.saved.get('ada/p1')?.length, 1);
});

test('saved work that this container did not restore or save is neither replaced nor cleared', async (context) => {
  const { control, container } = await setUp(context);
  const { keeper, folder, copy } = await container();
  await keeper.open(copy);
  writeFileSync(join(folder, 'first.txt'), 'first\n');
  assert.deepEqual(await keeper.saveAll(), []);
  // What is kept is now another version than the one this container knows.
  const [kept] = control.saved.get('ada/p1')!;
  const other = [{ ...kept, files: { ...kept.files, part: 'another.zip' } }];
  control.saved.set('ada/p1', other);

  writeFileSync(join(folder, 'first.txt'), 'second\n');
  const [told] = await keeper.saveAll();
  assert.match(told, /not replaced/);
  assert.deepEqual(control.saved.get('ada/p1'), other);

  rmSync(join(folder, 'first.txt'));
  const [stillKept] = await keeper.saveAll();
  assert.match(stillKept, /not cleared/);
  assert.deepEqual(control.saved.get('ada/p1'), other);
});

test('the saved work of a repository that the search no longer reaches is kept', async (context) => {
  const { control, container } = await setUp(context);
  const limits = { ...SAVE_LIMITS };
  const { keeper, folder, copy } = await container(limits);
  await keeper.open(copy);
  const inner = join(folder, 'deep', 'inner');
  mkdirSync(inner, { recursive: true });
  git(inner, 'init', '-q');
  writeFileSync(join(inner, 'only-copy.txt'), 'precious\n');
  assert.deepEqual(await keeper.saveAll(), []);
  const savedFolders = () => control.saved.get('ada/p1')?.map((work) => work.folder);
  assert.deepEqual(savedFolders(), ['deep/inner']);

  // The project grew past what is searched.
  limits.folders = 1;
  const [told] = await keeper.saveAll();
  assert.match(told, /more than 1 folders/);
  assert.deepEqual(savedFolders(), ['deep/inner']);

  rmSync(inner, { recursive: true });
  await keeper.saveAll();
  assert.deepEqual(savedFolders(), []);
});

test('work in a linked worktree is saved, and the worktree is there again at the same place', async (context) => {
  const { control, container } = await setUp(context);
  const first = await container();
  await first.keeper.open(first.copy);
  // Where the worktrees of a user's containers are kept: the same path in each of them.
  const worktrees = mkdtempSync(join(tmpdir(), 'worktrees-'));
  context.after(() => rmSync(worktrees, { recursive: true, force: true }));
  const outside = join(worktrees, 'worker-1');
  const inside = join(first.folder, '.trees', 'worker-2');
  git(first.folder, 'worktree', 'add', '-q', '-b', 'pengy/worker-1', outside);
  git(first.folder, 'worktree', 'add', '-q', '--detach', inside);
  writeFileSync(join(outside, 'committed.txt'), 'by the worker\n');
  git(outside, 'add', '.');
  git(outside, 'commit', '-qm', 'worker commit');
  writeFileSync(join(outside, 'readme.md'), 'staged by the worker\n');
  git(outside, 'add', 'readme.md');
  writeFileSync(join(outside, 'new.txt'), 'not added\n');
  rmSync(join(outside, 'gone.txt'));
  writeFileSync(join(inside, 'inside.txt'), 'inside\n');
  const before = [stateOf(outside), git(inside, 'rev-parse', 'HEAD'), git(inside, 'status', '--porcelain')];
  assert.deepEqual(await first.keeper.saveAll(), []);
  assert.equal(control.saved.get('ada/p1')?.length, 1, 'one saved work holds the repository and its worktrees');

  rmSync(outside, { recursive: true, force: true });
  const second = await container();
  assert.deepEqual(await second.keeper.open(second.copy), []);
  // The one inside the project is at the same place in the project's folder.
  const moved = join(second.folder, '.trees', 'worker-2');
  assert.deepEqual([stateOf(outside), git(moved, 'rev-parse', 'HEAD'), git(moved, 'status', '--porcelain')], before);
  assert.equal(readFileSync(join(outside, 'new.txt'), 'utf8'), 'not added\n');
  assert.ok(!existsSync(join(outside, 'gone.txt')));
});

test('a chat that works in a worktree of its own is given it back, not the project folder', async (context) => {
  const { control, container } = await setUp(context);
  const stored = control.dataOf('ada');
  const tree = await stored.projects.tree();
  const [workspace] = tree.workspaces;
  const home = workspace ?? (await stored.projects.createWorkspace('Own'));
  const workspaceId = home.id;
  const project = await stored.projects.createProject({
    workspaceId,
    name: 'App',
    instructions: '',
    folderPath: null,
    mode: 'code',
    extraFolders: [],
    remoteUrl: REPOSITORY
  });
  const chat = await stored.threads.create({
    title: 'Worker',
    titleSource: 'user',
    workspace: null,
    model: '',
    projectId: project.id,
    parentId: null,
    workspaceId,
    mode: 'code',
    permission: 'auto',
    sandbox: false
  });
  const worktrees = mkdtempSync(join(tmpdir(), 'worktrees-'));
  context.after(() => rmSync(worktrees, { recursive: true, force: true }));
  const own = join(worktrees, 'worker');
  const silent = { starting: () => undefined, ready: () => undefined, failed: () => undefined };
  const open = async () => {
    const { keeper, folder } = await container();
    const projects = new ContainerProjects(stored.projects, join(folder, '..'), keeper, silent);
    projects.worktreeOf = () => (existsSync(own) ? own : null);

    return { keeper, projects };
  };

  const first = await open();
  const folder = await first.projects.rootOf(chat.id);
  git(folder, 'worktree', 'add', '-q', '-b', 'pengy/worker', own);
  assert.equal(await first.projects.rootOf(chat.id), own);
  writeFileSync(join(own, 'mine.txt'), 'mine\n');
  await first.keeper.saveAll();

  rmSync(own, { recursive: true, force: true });
  const second = await open();
  // A review asks by the repository's address, for no chat; only the address of one of the user's projects is opened.
  const cloned = await second.projects.openRepository(REPOSITORY);
  assert.equal(git(cloned!, 'remote', 'get-url', 'origin').trim(), REPOSITORY);
  assert.equal(await second.projects.openRepository(`https://${HOST}/team/other.git`), undefined);
  assert.equal(await second.projects.rootOf(chat.id), own);
  assert.equal(readFileSync(join(own, 'mine.txt'), 'utf8'), 'mine\n');
});

test('repositories however deep and submodules are saved, and what cannot be is told', async (context) => {
  const { control, container } = await setUp(context);
  control.createRepository(HOST, 'team/part.git', { 'part.txt': 'part\n' });
  const first = await container();
  await first.keeper.open(first.copy);
  const deep = join(first.folder, 'a', 'b', 'c', 'd', 'e', 'f');
  mkdirSync(deep, { recursive: true });
  git(deep, 'init', '-q', '-b', 'main');
  writeFileSync(join(deep, 'deep.txt'), 'deep\n');
  // Not the synchronous helper: the server it clones from is in this process.
  await promisify(execFile)('git', ['submodule', 'add', '-q', `https://${HOST}/team/part.git`, 'part'], { cwd: first.folder });
  writeFileSync(join(first.folder, 'part', 'part.txt'), 'changed in the submodule\n');
  mkdirSync(join(first.folder, 'store.git'));
  git(join(first.folder, 'store.git'), 'init', '-q', '--bare');

  const [told, ...more] = await first.keeper.saveAll();
  assert.match(told, /store\.git is a bare repository, which is not saved/);
  assert.deepEqual(more, []);
  assert.deepEqual(
    control.saved
      .get('ada/p1')!
      .map((work) => work.folder)
      .sort(),
    ['.', 'a/b/c/d/e/f', 'part']
  );

  const second = await container();
  await second.keeper.open(second.copy);
  assert.equal(readFileSync(join(second.folder, 'a', 'b', 'c', 'd', 'e', 'f', 'deep.txt'), 'utf8'), 'deep\n');
  assert.equal(readFileSync(join(second.folder, 'part', 'part.txt'), 'utf8'), 'changed in the submodule\n');
  assert.match(git(second.folder, 'diff', '--cached', '--name-only'), /part/);
});

test('a plain folder with a repository inside it stays a plain folder', async (context) => {
  const { container } = await setUp(context);
  const first = await container();
  const plain = { ...first.copy, remoteUrl: '' };
  await first.keeper.open(plain);
  mkdirSync(join(first.folder, 'inner'), { recursive: true });
  git(join(first.folder, 'inner'), 'init', '-q', '-b', 'main');
  writeFileSync(join(first.folder, 'inner', 'own.txt'), 'inner\n');
  assert.deepEqual(await first.keeper.saveAll(), []);

  const second = await container();
  await second.keeper.open({ ...second.copy, remoteUrl: '' });
  assert.ok(!existsSync(join(second.folder, '.git')));
  assert.equal(readFileSync(join(second.folder, 'inner', 'own.txt'), 'utf8'), 'inner\n');
});

test('a folder that outlived its container and is not what was saved is moved aside, not overwritten', async (context) => {
  const { container } = await setUp(context);
  const first = await container();
  await first.keeper.open(first.copy);
  writeFileSync(join(first.folder, 'saved.txt'), 'saved\n');
  await first.keeper.saveAll();

  const second = await container();
  git(tmpdir(), 'init', '-q', second.folder);
  writeFileSync(join(second.folder, 'stale.txt'), 'stale\n');
  const [told] = await second.keeper.open(second.copy);
  assert.match(told, /moved to (\S+?)\.$/);
  const aside = /moved to (\S+?)\.$/.exec(told)![1];
  assert.equal(readFileSync(join(aside, 'stale.txt'), 'utf8'), 'stale\n');
  assert.equal(readFileSync(join(second.folder, 'saved.txt'), 'utf8'), 'saved\n');
});

test('a repository made here gets its address kept when a turn pushed everything and nothing is left to save', async (context) => {
  const { control, container } = await setUp(context);
  const first = await container();
  const recorded: string[] = [];
  await first.keeper.open({ ...first.copy, remoteUrl: '', recordRemoteUrl: async (url) => void recorded.push(url) });
  mkdirSync(first.folder, { recursive: true });
  control.createRepository(HOST, 'team/made.git', { 'seed.txt': 'seed\n' });
  git(first.folder, 'init', '-q', '-b', 'main');
  git(first.folder, 'remote', 'add', 'origin', `https://${HOST}/team/made.git`);
  // Not `git`, which would wait for the server this very process is.
  await promisify(execFile)('git', ['fetch', '-q', 'origin'], { cwd: first.folder });
  git(first.folder, 'reset', '-q', '--hard', 'origin/main');
  git(first.folder, 'branch', '-q', '--set-upstream-to', 'origin/main');
  writeFileSync(join(first.folder, 'own.txt'), 'made here\n');
  git(first.folder, 'add', '.');
  git(first.folder, 'commit', '-qm', 'made here');
  await promisify(execFile)('git', ['push', '-q', 'origin', 'main'], { cwd: first.folder });

  assert.deepEqual(await first.keeper.saveAll(), []);
  assert.equal(control.saved.get('ada/p1')?.length ?? 0, 0, 'everything is on the remote');
  assert.deepEqual(recorded, [`https://${HOST}/team/made.git`]);
  await first.keeper.saveAll();
  assert.equal(recorded.length, 1);
});
