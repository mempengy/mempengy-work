import { DatabaseProjects } from '@mempengy/core/data/database/projects';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStores } from '../support/stores';
import { ProjectStore } from '@mempengy/core/projects';

async function stores() {
  const dir = mkdtempSync(join(tmpdir(), 'code-folder-'));
  const { appDb, threads } = openStores(join(dir, 'app.db'));
  const projects = new ProjectStore(new DatabaseProjects(appDb), dir);
  const ws = (await projects.tree()).workspaces[0].id;

  return { dir, threads, projects, ws };
}

test('a code project cannot be created without a folder, and a work project can', async () => {
  const { projects, ws, dir } = await stores();
  await assert.rejects(projects.createProject(ws, 'App', { instructions: '', folderPath: null, mode: 'code' }), /needs a linked folder/);
  await assert.rejects(projects.createProject(ws, 'App', { instructions: '', folderPath: '', mode: 'code' }), /needs a linked folder/);
  assert.equal((await projects.createProject(ws, 'App', { instructions: '', folderPath: dir, mode: 'code' })).mode, 'code');
  assert.equal((await projects.createProject(ws, 'Notes')).mode, 'work');
});

test('the folder of a code project cannot be unlinked, but a work project can lose it', async () => {
  const { projects, ws, dir } = await stores();
  const code = await projects.createProject(ws, 'App', { instructions: '', folderPath: dir, mode: 'code' });
  await assert.rejects(projects.updateProject(code.id, { folderPath: null }), /needs a linked folder/);
  await projects.updateProject(code.id, { name: 'Renamed' });
  assert.equal((await projects.getProject(code.id))?.folderPath, dir);
  const work = await projects.createProject(ws, 'Notes', { instructions: '', folderPath: dir });
  await projects.updateProject(work.id, { folderPath: null });
  assert.equal((await projects.getProject(work.id))?.folderPath, null);
});

test('a code chat works in its project folder, and has no scratch folder to fall back on', async () => {
  const { projects, threads, ws, dir } = await stores();
  const project = await projects.createProject(ws, 'App', { instructions: '', folderPath: dir, mode: 'code' });
  const inProject = await threads.create(null, 'm', { title: 'Chat', projectId: project.id, parentId: null, workspaceId: ws, mode: 'code' });
  assert.equal(await projects.rootOf(inProject.id), dir);
  const orphan = await threads.create(null, 'm', { title: 'Chat', projectId: null, parentId: null, workspaceId: ws, mode: 'code' });
  await assert.rejects(projects.rootOf(orphan.id), /needs a project with a linked folder/);
  const work = await threads.create(null, 'm', { title: 'Chat', projectId: null, parentId: null, workspaceId: ws, mode: 'work' });
  assert.ok((await projects.rootOf(work.id)).includes('scratch'));
});

test('a code project with chats cannot be deleted, nor can a workspace holding one', async () => {
  const { projects, threads, ws, dir } = await stores();
  const project = await projects.createProject(ws, 'App', { instructions: '', folderPath: dir, mode: 'code' });
  await projects.createWorkspace('Other');
  const thread = await threads.create(dir, 'm', { title: 'chat', projectId: project.id, parentId: null, workspaceId: ws, mode: 'code' });
  await assert.rejects(projects.deleteProject(project.id), /still has 1 code chat/);
  await assert.rejects(projects.deleteWorkspace(ws), /still has 1 code chat/);
  assert.ok(await projects.getProject(project.id), 'nothing was deleted');
  await threads.delete(thread.id);
  await projects.deleteProject(project.id);
  assert.equal(await projects.getProject(project.id), undefined);
});
