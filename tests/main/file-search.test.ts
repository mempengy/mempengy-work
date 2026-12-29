import { DatabaseProjects } from '@mempengy/core/data/database/projects';
import { localPanel, localSearch } from '@mempengy/core/workspace';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FileSearch } from '@mempengy/core/file-search';
import { ProjectStore } from '@mempengy/core/projects';
import { SearchService } from '@mempengy/core/search';
import { openStores } from '../support/stores';

async function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pengy-file-search-')));
  const write = (path: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), 'x');
  };

  const { appDb, threads } = openStores(join(dir, 'a.db'));
  const projects = new ProjectStore(new DatabaseProjects(appDb), join(dir, 'data'));
  const workspaceId = (await projects.tree()).workspaces[0].id;
  const chat = async (projectId: string | null, mode: 'work' | 'code' = 'work') =>
    (await threads.create(null, 'm', { title: 'x', projectId, parentId: null, workspaceId, mode })).id;
  const search = new FileSearch({ projects, threads, search: localSearch(new SearchService()), panel: localPanel });

  return { dir, write, projects, workspaceId, chat, search };
}

test('files of every project and loose chat are found by name, with the path a file tab takes', async () => {
  const { dir, write, projects, workspaceId, chat, search } = await setup();
  write('web/src/SearchDialog.tsx');
  write('shared/dialog-copy.ts');
  write('web/dialog/unrelated.ts');
  const project = await projects.createProject(workspaceId, 'Web', { folderPath: join(dir, 'web'), extraFolders: [join(dir, 'shared')] });
  const loose = await chat(null);
  write(`data/scratch/${loose}/dialog.md`);

  const hits = await search.find('dialog', 'work', null);
  assert.deepEqual(
    hits.map((hit) => [hit.name, hit.path, hit.directory, hit.projectId, hit.threadId]).sort(),
    [
      ['SearchDialog.tsx', 'src/SearchDialog.tsx', 'src', project.id, null],
      ['dialog-copy.ts', join(dir, 'shared', 'dialog-copy.ts'), 'shared', project.id, null],
      ['dialog.md', 'dialog.md', '', null, loose]
    ].sort()
  );
  assert.equal(hits.at(-1)!.name, 'SearchDialog.tsx', 'a name that starts with the word comes before one that only holds it');
  assert.deepEqual(await search.find('dialog', 'code', null), []);
});

test("the open chat's files come first, and every word must be in the name", async () => {
  const { dir, write, projects, workspaceId, chat, search } = await setup();
  write('one/report.md');
  write('two/old-report.md');
  write('two/summary.md');
  await projects.createProject(workspaceId, 'One', { folderPath: join(dir, 'one') });
  const two = await projects.createProject(workspaceId, 'Two', { folderPath: join(dir, 'two') });

  const names = async (query: string, currentThreadId: string | null) => {
    const hits = await search.find(query, 'work', currentThreadId);

    return hits.map((hit) => hit.name);
  };

  assert.deepEqual(await names('report', await chat(two.id)), ['old-report.md', 'report.md']);
  assert.deepEqual(await names('old report', null), ['old-report.md']);
});
