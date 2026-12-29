import { DatabaseProjects } from '@mempengy/core/data/database/projects';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CompositeBackend } from 'deepagents';
import { GuardedFilesystemBackend } from '@mempengy/core/agent/guarded-backend';
import { inFolders } from '@mempengy/core/agent/folder-paths';
import { rootFor } from '@mempengy/core/agent/roots';
import { openStores } from '../support/stores';
import { ProjectStore } from '@mempengy/core/projects';
import { buildSeatbeltProfile } from '@mempengy/core/sandbox/seatbelt';
import { SnapshotStore, turnsByFolder } from '@mempengy/core/snapshots';

const setup = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'folders-')));
  const make = (name: string) => {
    mkdirSync(join(dir, name), { recursive: true });

    return join(dir, name);
  };

  // oxlint-disable-next-line id-denylist -- `data` is the fixture property the tests read, and property keys are kept
  return { dir, make, web: make('web'), api: make('api'), data: make('data') };
};

test('a project keeps added folders, and refuses ones that overlap or are private', async () => {
  const { dir, make, web, api, data: dataDir } = setup();
  const { appDb, threads } = openStores(join(dir, 'a.db'));
  const projects = new ProjectStore(new DatabaseProjects(appDb), dataDir);
  const ws = (await projects.tree()).workspaces[0].id;
  const project = await projects.createProject(ws, 'Shop', { instructions: '', folderPath: web, mode: 'code', extraFolders: [api, api] });
  assert.deepEqual((await projects.getProject(project.id))!.extraFolders, [api]);
  await assert.rejects(projects.updateProject(project.id, { extraFolders: [make('web/inner')] }), /overlaps/);
  await assert.rejects(projects.updateProject(project.id, { extraFolders: [dir] }), /overlaps/);
  await assert.rejects(projects.updateProject(project.id, { extraFolders: [join(dataDir)] }), /cannot be added/);
  await assert.rejects(projects.updateProject(project.id, { extraFolders: [join(dir, 'nope')] }), /not a folder/);
  symlinkSync(web, join(dir, 'alias'));
  await assert.rejects(projects.updateProject(project.id, { extraFolders: [join(dir, 'alias')] }), /overlaps/);
  // "Set as main" swaps the two.
  await projects.updateProject(project.id, { folderPath: api, extraFolders: [web] });
  assert.equal((await projects.getProject(project.id))!.folderPath, api);
  const thread = await threads.create(null, 'm', { title: 'x', projectId: project.id, parentId: null, workspaceId: ws, mode: 'code' });
  assert.deepEqual(await projects.foldersOf(thread.id), { folders: [web], missing: [], readOnly: false });
});

test('relative and virtual paths stay in the main folder; absolute ones reach their added folder and no further', () => {
  const { web, api, dir } = setup();
  assert.deepEqual(rootFor(web, [api], '/src/a.ts'), { root: web, path: '/src/a.ts', added: false });
  assert.deepEqual(rootFor(web, [api], `${api}/src/a.ts`), { root: api, path: 'src/a.ts', added: true });
  assert.equal(rootFor(web, [api], `${api}-other/a.ts`).added, false);
  assert.equal(rootFor(web, [api], `${api}/../web/a.ts`).added, false);
  const cfg = { configurable: { workspace: web, folders: [api] } };
  assert.equal(inFolders(cfg, `${api}/a.txt`, true), join(api, 'a.txt'));
  symlinkSync(dir, join(api, 'out'));
  assert.throws(() => inFolders(cfg, `${api}/out/x`), /outside/);
  assert.throws(() => inFolders({ configurable: { ...cfg.configurable, readOnlyFolders: true } }, `${api}/a.txt`, true), /read-only/);
});

test('the file tools read and write an added folder by its absolute path, never its .git', async () => {
  const { web, api } = setup();
  writeFileSync(join(web, 'w.txt'), 'web');
  const files = new CompositeBackend(new GuardedFilesystemBackend({ rootDir: web, virtualMode: true }), {
    [`${api}/`]: new GuardedFilesystemBackend({ rootDir: api, virtualMode: true })
  });
  await files.write(`${api}/a.txt`, 'from the agent');
  assert.equal(readFileSync(join(api, 'a.txt'), 'utf8'), 'from the agent');
  assert.match(JSON.stringify(await files.read(`${api}/a.txt`)), /from the agent/);
  const gitWrite = await files.write(`${api}/.git/config`, 'x');
  assert.ok(gitWrite.error);
  assert.match(JSON.stringify(await files.grep('agent', '/')), new RegExp(`${api}/a.txt`));
  assert.match(JSON.stringify(await files.ls(api)), new RegExp(`${api}/a.txt`));
});

test('the sandbox lets commands write to added folders but not to their git data', () => {
  const { web, api, dir } = setup();
  const profile = buildSeatbeltProfile({ workspace: web, folders: [api], network: false, denyReadPaths: [] }, dir);
  assert.ok(profile.includes(`(allow file-write* (subpath "${api}"))`));
  assert.ok(profile.includes(`(deny file-write* (subpath "${api}/.git"))`));
});

test('rewind history is split by folder, and follows the folder a turn recorded', async () => {
  const { dir, web, api } = setup();
  const snaps = new SnapshotStore(join(dir, 'snaps'));
  writeFileSync(join(api, 'a.txt'), 'before');
  const start = (await snaps.track(api))!;
  writeFileSync(join(api, 'a.txt'), 'after');
  const end = (await snaps.track(api))!;
  const turns = turnsByFolder(web, [
    { start: null, end: null },
    { start: 'm', end: 'm', root: api, folders: { [web]: { start: null, end: null } } },
    { start: null, end: null, folders: { [api]: { start, end } } }
  ]);
  assert.equal(turns.get(web)!.length, 3);
  assert.equal(turns.get(api)!.length, 2);
  await snaps.revert(api, [{ start, end }]);
  assert.equal(readFileSync(join(api, 'a.txt'), 'utf8'), 'before');
});
