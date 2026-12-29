import { DatabaseProjects } from '@mempengy/core/data/database/projects';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tool } from 'langchain';
import { z } from 'zod';
import { createFilesHereGuard } from '@mempengy/core/agent/tools/files-here';
import { openAppDatabase } from '@mempengy/core/domains';
import { findEarlierFolders, onlyFoldersIn } from '@mempengy/core/folder-access';
import { runAsOwner } from '@mempengy/core/ownership';
import { ProjectStore } from '@mempengy/core/projects';
import { storageRegistry } from '@mempengy/core/storage';

const makeRoot = () => realpathSync(mkdtempSync(join(tmpdir(), 'pengy-folder-access-')));

test('a user keeps to the allowed folders, links and folders that are not there yet included', () => {
  const root = makeRoot();
  const own = join(root, 'own');
  mkdirSync(join(own, 'project'), { recursive: true });
  mkdirSync(join(root, 'own-neighbour'));
  symlinkSync(root, join(own, 'way-out'));
  const mayUse = onlyFoldersIn([own]);
  assert.ok(mayUse(own));
  assert.ok(mayUse(join(own, 'project')));
  assert.ok(mayUse(join(own, 'new', 'folder')));
  assert.equal(mayUse(root), false);
  assert.equal(mayUse(join(root, 'own-neighbour')), false);
  assert.equal(mayUse(join(own, '..', 'own-neighbour')), false);
  assert.equal(mayUse(join(own, 'way-out')), false);
  assert.equal(mayUse(join(own, 'way-out', 'not-there-yet')), false);
});

test('a folder made before users had their own area belongs to whoever made the first project on it', async () => {
  const root = makeRoot();
  const db = await openAppDatabase(await storageRegistry.openDatabase(undefined, { defaultPath: join(root, 'test.db'), featureDir: join(root, 'features') }));
  const hers = join(root, 'hers-1a2b');
  mkdirSync(join(hers, 'inside'), { recursive: true });
  const makeProject = (ownerId: string, folderPath: string) =>
    runAsOwner(ownerId, async () => {
      const projects = new ProjectStore(new DatabaseProjects(db), root, [], { isSeeding: false });
      const workspace = await projects.createWorkspace('Workspace');
      const project = await projects.createProject(workspace.id, 'Project', { folderPath });
      await new Promise((resolve) => setTimeout(resolve, 5));

      return project;
    });

  await makeProject('hub:alice', hers);
  await makeProject('hub:bob', hers);
  await makeProject('hub:bob', join(hers, 'inside'));
  await makeProject('hub:bob', join(root, '..'));
  assert.deepEqual(await runAsOwner('hub:alice', () => findEarlierFolders(db, root)), [hers]);
  assert.deepEqual(await runAsOwner('hub:bob', () => findEarlierFolders(db, root)), []);
  await db.destroy();
});

test('a project saved before the rule is refused when it is used', async () => {
  const root = makeRoot();
  const outside = join(root, 'outside');
  const extra = join(root, 'extra');
  const own = join(root, 'data', 'own');
  for (const folder of [outside, extra, own]) {
    mkdirSync(folder, { recursive: true });
  }

  const db = await openAppDatabase(await storageRegistry.openDatabase(undefined, { defaultPath: join(root, 'test.db'), featureDir: join(root, 'features') }));
  await runAsOwner('hub:bob', async () => {
    const earlier = new ProjectStore(new DatabaseProjects(db), join(root, 'data'), [], { isSeeding: false });
    const workspace = await earlier.createWorkspace('Workspace');
    const project = await earlier.createProject(workspace.id, 'Project', { folderPath: outside, extraFolders: [extra] });
    await db
      .insertInto('threads')
      .values({ id: 'chat-1', title: 'Chat', model: '', created_at: 1, updated_at: 1, project_id: project.id, workspace_id: workspace.id })
      .execute();

    const projects = new ProjectStore(new DatabaseProjects(db), join(root, 'data'), [], { isSeeding: false, ownDir: own, mayUse: onlyFoldersIn([own]) });
    await assert.rejects(projects.rootOf('chat-1'), /not a folder you can use/);
    assert.deepEqual(await projects.foldersOf('chat-1'), { folders: [], missing: [extra], readOnly: false });
    assert.deepEqual(await projects.missingFolders(project.id), [outside, extra]);
    assert.equal(projects.usableFolder(outside), null);
    await assert.rejects(projects.updateProject(project.id, { folderPath: extra }), /not a folder you can use/);
    await projects.updateProject(project.id, { folderPath: null, extraFolders: [] });
    const chatFolder = await projects.rootOf('chat-1');
    assert.ok(chatFolder.startsWith(own), 'with no folder of its own it gets one in the user’s area');
  });
  await db.destroy();
});

test('a tool that opens files here is refused for a folder that is somewhere else', async () => {
  const calls: string[] = [];
  const makeTool = (name: string) =>
    tool(
      async () => {
        calls.push(name);

        return 'done';
      },
      { name, description: name, schema: z.object({}) }
    );
  const guard = createFilesHereGuard(new Set(['reads_here']), (folder, chatId) => folder === '/here' && chatId === 'chat-1');
  const tools = [makeTool('reads_here'), makeTool('reads_there')];
  // Tools are asked for at every run: a second round must not wrap them again.
  guard(tools);
  const [here, there] = guard(tools);
  const call = (target: (typeof tools)[number], workspace: string, folders: string[] = []) =>
    target.invoke({}, { configurable: { thread_id: 'chat-1', workspace, folders } });
  assert.equal(await call(here, '/here'), 'done');
  assert.match(String(await call(here, '/data/private')), /^Error: this tool cannot reach/);
  assert.match(String(await call(here, '/here', ['/data/private'])), /^Error: this tool cannot reach/);
  assert.equal(await call(there, '/data/private'), 'done');
  assert.deepEqual(calls, ['reads_here', 'reads_there']);
});
