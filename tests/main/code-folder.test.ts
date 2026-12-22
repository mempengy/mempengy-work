import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ThreadStore } from '../../src/main/db';
import { ProjectStore } from '../../src/main/projects';

function stores() {
  const dir = mkdtempSync(join(tmpdir(), 'code-folder-'));
  const threads = new ThreadStore(join(dir, 'app.db'));
  const projects = new ProjectStore(threads.db, dir);
  const ws = projects.tree().workspaces[0].id;

  return { dir, threads, projects, ws };
}

test('a code project cannot be created without a folder, and a work project can', () => {
  const { projects, ws, dir } = stores();
  assert.throws(() => projects.createProject(ws, 'App', '', null, 'code'), /needs a linked folder/);
  assert.throws(() => projects.createProject(ws, 'App', '', '', 'code'), /needs a linked folder/);
  assert.equal(projects.createProject(ws, 'App', '', dir, 'code').mode, 'code');
  assert.equal(projects.createProject(ws, 'Notes').mode, 'work');
});

test('the folder of a code project cannot be unlinked, but a work project can lose it', () => {
  const { projects, ws, dir } = stores();
  const code = projects.createProject(ws, 'App', '', dir, 'code');
  assert.throws(() => projects.updateProject(code.id, { folderPath: null }), /needs a linked folder/);
  projects.updateProject(code.id, { name: 'Renamed' });
  assert.equal(projects.getProject(code.id)?.folderPath, dir);
  const work = projects.createProject(ws, 'Notes', '', dir);
  projects.updateProject(work.id, { folderPath: null });
  assert.equal(projects.getProject(work.id)?.folderPath, null);
});

test('a code chat works in its project folder, and has no scratch folder to fall back on', () => {
  const { projects, threads, ws, dir } = stores();
  const project = projects.createProject(ws, 'App', '', dir, 'code');
  const inProject = threads.create(null, 'm', 'Chat', project.id, null, ws, 'code');
  assert.equal(projects.rootOf(inProject.id), dir);
  const orphan = threads.create(null, 'm', 'Chat', null, null, ws, 'code');
  assert.throws(() => projects.rootOf(orphan.id), /needs a project with a linked folder/);
  const work = threads.create(null, 'm', 'Chat', null, null, ws, 'work');
  assert.ok(projects.rootOf(work.id).includes('scratch'));
});

test('a code project with chats cannot be deleted, nor can a workspace holding one', () => {
  const { projects, threads, ws, dir } = stores();
  const project = projects.createProject(ws, 'App', '', dir, 'code');
  projects.createWorkspace('Other');
  const thread = threads.create(dir, 'm', 'chat', project.id, null, ws, 'code');
  assert.throws(() => projects.deleteProject(project.id), /still has 1 code chat/);
  assert.throws(() => projects.deleteWorkspace(ws), /still has 1 code chat/);
  assert.ok(projects.getProject(project.id), 'nothing was deleted');
  threads.delete(thread.id);
  projects.deleteProject(project.id);
  assert.equal(projects.getProject(project.id), undefined);
});
