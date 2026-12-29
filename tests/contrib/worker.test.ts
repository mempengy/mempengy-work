import { DatabaseProjects } from '@mempengy/core/data/database/projects';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFeatureFixture, wrapFeatureDatabase, dataSideOf } from '../support/db-fixture';
import { openStores } from '../support/stores';
import { createWorkerData, type WorkerDatabase } from '@mempengy/features/worker/data/database';
import { WorkerStore } from '@mempengy/features/worker/server/store';
import { schema as workerSchema } from '@mempengy/features/worker/data/schema';
import { workerTools } from '@mempengy/features/worker/server/tools';
import { interruptFor } from '@mempengy/core/agent/permissions';
import { toolsForMode } from '@mempengy/core/agent/modes';

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'workers-data-'));
  const root = mkdtempSync(join(tmpdir(), 'workers-repo-'));
  const git = (cwd: string, ...gitArgs: string[]) => execFileSync('git', gitArgs, { cwd, stdio: 'pipe' }).toString();
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'T');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, 'a.txt'), 'one\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'first');
  const { db, threads, appDb } = openStores(join(dataDir, 'app.db'));
  const { raw: workerDatabase, db: workerDb } = openFeatureFixture<WorkerDatabase>(workerSchema);
  const store = new WorkerStore(createWorkerData(dataSideOf(workerDb)), dataDir);
  const parent = await threads.create(null, 'm', { title: 'Parent', projectId: null, parentId: null, workspaceId: null, mode: 'code' });
  const spawn = async (name: string) => {
    const wt = await store.createWorktree(root, name);
    const child = await threads.create(null, 'm', { title: `Worker · ${name}`, projectId: null, parentId: parent.id, workspaceId: null, mode: 'code' });
    await store.register({ threadId: child.id, parentThreadId: parent.id, name, ...wt });

    return { child, wt };
  };

  // oxlint-disable-next-line id-denylist -- `data` is the fixture property the tests read, and property keys are kept
  return { root, g: git, db, appDb, workerDatabase, threads, store, parent, spawn, data: dataDir };
}

test('a worker gets its own worktree and branch, outside the project folder, from the last commit', async () => {
  const { root, store, spawn, g } = await setup();
  writeFileSync(join(root, 'uncommitted.txt'), 'mine\n');
  const { child, wt } = await spawn('Auth tests');
  assert.match(wt.branch, /^pengy\/auth-tests-[0-9a-f]{6}$/);
  assert.ok(existsSync(join(wt.path, 'a.txt')));
  assert.ok(!existsSync(join(wt.path, 'uncommitted.txt')), 'uncommitted work is not copied');
  assert.ok(!wt.path.startsWith(root));
  assert.equal(store.pathOf(child.id), wt.path);
  assert.match(g(root, 'branch', '--list', 'pengy/*'), /auth-tests/);
});

test('finishing saves the work as a commit once, and tells the parent once', async () => {
  const { store, spawn, parent, g } = await setup();
  const { child, wt } = await spawn('docs');
  writeFileSync(join(wt.path, 'docs.md'), 'hello\n');
  const row = await store.finish(child.id, 'done', 'Wrote the docs.\nAll good.');
  assert.equal(row?.status, 'done');
  assert.match(g(wt.path, 'log', '-1', '--format=%s'), /Worker docs: Wrote the docs\./);
  assert.match(await store.changes(row!), /docs\.md/);
  const done = store.finished(parent.id);
  assert.deepEqual(
    done.map((worker) => worker.name),
    ['docs']
  );
  assert.equal(store.finished(parent.id).length, 1, 'only telling the parent settles it');
  await store.markTold(done.map((worker) => worker.threadId));
  assert.deepEqual(store.finished(parent.id), []);
});

test('merging brings the work into the project and removes the worktree and branch', async () => {
  const { root, store, spawn, g } = await setup();
  const { child, wt } = await spawn('feature');
  writeFileSync(join(wt.path, 'new.txt'), 'from worker\n');
  await store.finish(child.id, 'done', 'Added new.txt');
  const record = store.get(child.id)!;
  const result = await store.merge(root, record);
  assert.equal(result.ok, true);
  assert.equal(readFileSync(join(root, 'new.txt'), 'utf8'), 'from worker\n');
  assert.ok(!existsSync(wt.path));
  assert.equal(g(root, 'branch', '--list', 'pengy/*').trim(), '');
  assert.equal(store.get(child.id)?.status, 'merged');
  assert.equal(store.pathOf(child.id), null);
});

test('a merge conflict is undone: the project folder is left as it was', async () => {
  const { root, store, spawn, g } = await setup();
  const { child, wt } = await spawn('clash');
  writeFileSync(join(wt.path, 'a.txt'), 'worker line\n');
  await store.finish(child.id, 'done', 'changed a');
  writeFileSync(join(root, 'a.txt'), 'user line\n');
  g(root, 'commit', '-qam', 'user change');
  const result = await store.merge(root, store.get(child.id)!);
  assert.equal(result.ok, false);
  assert.match((result as { reason: string }).reason, /conflicts in: a\.txt/);
  assert.equal(g(root, 'status', '--porcelain').trim(), '');
  assert.ok(!existsSync(join(root, '.git/MERGE_HEAD')));
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'user line\n');
  assert.equal(store.get(child.id)?.status, 'done', 'still there to retry or discard');
});

test('discarding deletes the worktree and branch; a running worker cannot be merged', async () => {
  const { root, store, spawn, g } = await setup();
  const { child, wt } = await spawn('tmp');
  const early = await store.merge(root, store.get(child.id)!);
  assert.equal(early.ok, false);
  await store.remove(root, store.get(child.id)!, 'discarded');
  assert.ok(!existsSync(wt.path));
  assert.equal(g(root, 'branch', '--list', 'pengy/*').trim(), '');
});

test('a worker that was running when the app closed comes back as interrupted', async () => {
  const { store, spawn, data: dataDir, workerDatabase } = await setup();
  const { child } = await spawn('lost');
  assert.equal(store.get(child.id)?.status, 'running');
  const again = new WorkerStore(createWorkerData(dataSideOf<WorkerDatabase>(wrapFeatureDatabase(workerDatabase))), dataDir);
  await again.whenReady();
  assert.equal(again.get(child.id)?.status, 'interrupted');
});

test('the tools refuse from inside a worker, cap running workers, and wait for approval', async () => {
  const { store, spawn, parent, root } = await setup();
  const { child } = await spawn('one');
  const started: string[] = [];
  const tools = Object.fromEntries(
    (
      workerTools({
        workers: store,
        rootOf: () => root,
        startChat: (_p, name) => {
          started.push(name);

          return 'x';
        },
        stop: () => {}
      }) as unknown as {
        name: string;
        invoke: (input: unknown, config: unknown) => Promise<string>;
      }[]
    ).map((tool) => [tool.name, tool])
  );
  const as = (id: string) => ({ configurable: { thread_id: id } });
  assert.match(await tools.worker_spawn.invoke({ name: 'x', task: 'do the thing please' }, as(child.id)), /cannot start or manage workers/);
  assert.match(await tools.worker_spawn.invoke({ name: 'one', task: 'do the thing please' }, as(parent.id)), /already exists/);
  await spawn('two');
  await spawn('three');
  assert.match(await tools.worker_spawn.invoke({ name: 'four', task: 'do the thing please' }, as(parent.id)), /3 workers are already running/);
  assert.deepEqual(started, []);
  assert.match(await tools.worker_status.invoke({}, as(parent.id)), /one: running/);
  for (const mode of ['ask', 'edits'] as const) {
    for (const toolName of ['worker_spawn', 'worker_merge', 'worker_discard']) {
      assert.ok(interruptFor(mode)[toolName], `${mode} ${toolName}`);
    }
  }

  assert.equal(toolsForMode('work', Object.values(tools) as never).length, 0);
  assert.equal(toolsForMode('code', Object.values(tools) as never).length, 4);
});

test('a worker chat works in its worktree, and goes back to its project folder once merged', async () => {
  const { root, store, spawn, data: dataDir, db, appDb } = await setup();
  const { ProjectStore } = await import('@mempengy/core/projects');
  const projects = new ProjectStore(new DatabaseProjects(appDb), dataDir);
  const ws = (await projects.tree()).workspaces[0].id;
  const project = await projects.createProject(ws, 'App', { instructions: '', folderPath: root, mode: 'code' });
  projects.worktreeOf = (id) => store.pathOf(id);
  const { child, wt } = await spawn('inplace');
  db.prepare('UPDATE threads SET project_id = ? WHERE id = ?').run(project.id, child.id);
  assert.equal(await projects.rootOf(child.id), wt.path);
  await store.remove(root, store.get(child.id)!, 'discarded');
  assert.equal(await projects.rootOf(child.id), root);
});

test(
  'installed dependencies are cloned into the worktree only when git ignores them, and never end up in a commit',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { root, g, store, spawn } = await setup();
    mkdirSync(join(root, 'node_modules/pkg'), { recursive: true });
    writeFileSync(join(root, 'node_modules/pkg/index.js'), 'module.exports = 1\n');
    // Not ignored: a copy could be committed, so none is made.
    const plain = await spawn('plain');
    assert.equal(plain.wt.deps, false);
    assert.ok(!existsSync(join(plain.wt.path, 'node_modules')));
    writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
    g(root, 'add', '.gitignore');
    g(root, 'commit', '-qm', 'ignore deps');
    const withDeps = await spawn('withdeps');
    assert.equal(withDeps.wt.deps, true);
    assert.equal(readFileSync(join(withDeps.wt.path, 'node_modules/pkg/index.js'), 'utf8'), 'module.exports = 1\n');
    // A copy, not a link: changing it leaves the user's own dependencies alone.
    writeFileSync(join(withDeps.wt.path, 'node_modules/pkg/index.js'), 'changed\n');
    assert.equal(readFileSync(join(root, 'node_modules/pkg/index.js'), 'utf8'), 'module.exports = 1\n');
    writeFileSync(join(withDeps.wt.path, 'x.txt'), 'x\n');
    await store.finish(withDeps.child.id, 'done', 'made x');
    assert.equal(g(withDeps.wt.path, 'show', '--name-only', '--format=', 'HEAD').trim(), 'x.txt');
  }
);

test('a running worker that stopped for an approval is flagged as waiting; a finished one never is', async () => {
  const { store, spawn, parent } = await setup();
  const asks = await spawn('asks');
  const quiet = await spawn('quiet');
  await store.finish(quiet.child.id, 'done', 'ok');
  const workers = store.info(parent.id, () => true);
  assert.equal(workers.find((worker) => worker.name === 'asks')?.waiting, true);
  assert.equal(workers.find((worker) => worker.name === 'quiet')?.waiting, false);
  assert.equal(store.info(parent.id).find((worker) => worker.threadId === asks.child.id)?.waiting, false);
});

test('a search finds a worker by its name or its report, with the match marked, newest first', async () => {
  const { store, spawn } = await setup();
  const first = await spawn('Auth tests');
  const second = await spawn('Docs');
  await store.setStatus(second.child.id, 'done', 'Wrote the API docs for the auth module.');
  const hits = store.search('auth', 10);
  assert.deepEqual(
    hits.map((hit) => hit.threadId),
    [second.child.id, first.child.id]
  );
  assert.ok(hits[0].snippet.includes('\u0001auth\u0002'));
  assert.deepEqual(store.search('nothing like it', 10), []);
  assert.deepEqual(store.search('%', 10), [], 'a wildcard in the query matches nothing but itself');
  assert.equal(store.search('auth', 1).length, 1);
});
