import { DatabaseProjects } from '@mempengy/core/data/database/projects';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStores } from '../../tests/support/stores';
import { ProjectStore } from '@mempengy/core/projects';

const dir = mkdtempSync(join(tmpdir(), 'pengy-proj-'));
const folder = join(dir, 'client-site');
mkdirSync(folder);

// Existing install: tasks that used a folder, and one that used none.
const { appDb, threads } = openStores(join(dir, 'a.db'));
const old1 = await threads.create(folder, 'm', { title: 'old one' });
const old2 = await threads.create(folder, 'm', { title: 'old two' });
const old3 = await threads.create(null, 'm', { title: 'no folder' });
const ps = new ProjectStore(new DatabaseProjects(appDb), dir);
await ps.ready();
let tree = await ps.tree();
assert.equal(tree.workspaces.length, 1);
assert.equal(tree.workspaces[0].name, 'Personal');
assert.equal(tree.projects.length, 1);
assert.equal(tree.projects[0].name, 'client-site');
assert.equal(tree.projects[0].folderPath, folder);
const rows = Object.fromEntries((await threads.list()).map((row) => [row.id, row.projectId]));
assert.equal(rows[old1.id], tree.projects[0].id);
assert.equal(rows[old2.id], tree.projects[0].id);
assert.equal(rows[old3.id], null);
// Every task belongs to a workspace: project tasks follow their project, the rest get the first one.
const wsOf = Object.fromEntries((await threads.list()).map((row) => [row.id, row.workspaceId]));
assert.equal(wsOf[old1.id], tree.workspaces[0].id);
assert.equal(wsOf[old2.id], tree.workspaces[0].id);
assert.equal(wsOf[old3.id], tree.workspaces[0].id);
assert.equal(await ps.rootOf(old1.id), folder);
// Running the migration again changes nothing.
await new ProjectStore(new DatabaseProjects(appDb), dir).ready();
assert.equal((await ps.tree()).projects.length, 1);

// A project with no folder works out of app storage.
const ws = tree.workspaces[0].id;
const project = await ps.createProject(ws, '  Launch  ', { instructions: 'Always answer in French.' });
const th = await threads.create(null, 'm', { title: 'x', projectId: project.id });
const root = await ps.rootOf(th.id);
assert.ok(root.startsWith(join(dir, 'projects', project.id)) && existsSync(root));
assert.equal(await ps.instructionsOf(th.id), 'Always answer in French.');
assert.equal(project.name, 'Launch');
const projectSide = await threads.clone(th.id, { title: 'Project side chat' });
await threads.markSideChat(projectSide.id, { type: 'doc', label: 'Brief', quote: '' });
assert.equal(await ps.rootOf(projectSide.id), root, 'side chats share linked or project-storage roots');
assert.equal(await ps.instructionsOf(projectSide.id), await ps.instructionsOf(th.id));
await threads.delete(projectSide.id);

// A task with no project gets its own scratch directory, removed with it.
const scratch = await ps.rootOf(old3.id);
assert.ok(scratch.includes('scratch') && existsSync(scratch));
const side = await threads.clone(old3.id, { title: 'Side chat' });
await threads.markSideChat(side.id, { type: 'general', label: 'New side chat', quote: '' });
assert.equal(await ps.rootOf(side.id), scratch, "side chats share a projectless parent task's scratch folder");
assert.ok(!(await threads.list()).some((row) => row.id === side.id), 'side chats are hidden from the normal task list');
await ps.forgetThread(side.id);
assert.ok(existsSync(scratch), 'cleaning a side chat does not remove its parent scratch folder');
await threads.delete(side.id);
await ps.forgetThread(old3.id);
assert.ok(!existsSync(scratch));

// Linking a folder later switches the root; a vanished folder is a clear error.
await ps.updateProject(project.id, { folderPath: folder });
assert.equal(await ps.rootOf(th.id), folder);
await ps.updateProject(project.id, { folderPath: join(dir, 'gone') });
await assert.rejects(() => ps.rootOf(th.id), /no longer exists/);

// Moving a task, renaming, and deleting: tasks survive, storage goes, a linked folder is untouched.
await ps.updateProject(project.id, { folderPath: null, name: 'Launch 2' });
const file = join(await ps.rootOf(th.id), 'a.txt');
writeFileSync(file, 'x');
await threads.move(old2.id, project.id);
assert.equal((await threads.list()).find((row) => row.id === old2.id)!.projectId, project.id);
await ps.deleteProject(project.id);
assert.ok(!existsSync(file));
assert.equal((await threads.list()).find((row) => row.id === th.id)!.projectId, null);
await ps.deleteProject(tree.projects[0].id);
assert.ok(existsSync(folder));

// Workspaces: the last one cannot be deleted; deleting one removes its projects.
await assert.rejects(() => ps.deleteWorkspace(ws), /at least one/);
await ps.createWorkspace('Work');
tree = await ps.tree();
const work = tree.workspaces.find((workspace) => workspace.name === 'Work')!;
const wp = await ps.createProject(work.id, 'Q4');

// A no-project task can be moved between workspaces; moving takes it out of its project.
const loose = await threads.create(null, 'm', { title: 'loose', projectId: null, parentId: null, workspaceId: ws });
assert.equal((await threads.list()).find((row) => row.id === loose.id)!.workspaceId, ws);
await threads.moveWorkspace(loose.id, work.id);
const moved = (await threads.list()).find((row) => row.id === loose.id)!;
assert.equal(moved.workspaceId, work.id);
assert.equal(moved.projectId, null);
// Moving a task into a project follows that project's workspace.
await threads.move(loose.id, wp.id);
const inProj = (await threads.list()).find((row) => row.id === loose.id)!;
assert.equal(inProj.workspaceId, work.id);
assert.equal(inProj.projectId, wp.id);

// Deleting a workspace keeps its projectless tasks, now in the first workspace.
const qs = await threads.create(null, 'm', { title: 'in work', projectId: null, parentId: null, workspaceId: work.id });
await ps.deleteWorkspace(work.id);
assert.equal(await ps.getProject(wp.id), undefined);
assert.equal((await threads.list()).find((row) => row.id === loose.id)!.workspaceId, ws);
assert.equal((await threads.list()).find((row) => row.id === qs.id)!.workspaceId, ws);
assert.equal((await threads.list()).find((row) => row.id === loose.id)!.projectId, null);
await assert.rejects(() => ps.createProject(work.id, 'x'), /No such workspace/);
console.log('projects ok');
