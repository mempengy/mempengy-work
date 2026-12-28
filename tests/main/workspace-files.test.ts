import { localPanel } from '@mempengy/core/workspace';
import { listTree } from '@mempengy/core/change-tracker';
import { gitChanges } from '@mempengy/core/git-state';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceFiles } from '@mempengy/core/workspace-files';

function setup() {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'pengy-files-')));
  const [main, added] = [join(top, 'main'), join(top, 'added')];
  for (const folder of [main, added]) {
    mkdirSync(folder);
  }

  writeFileSync(join(main, 'a.txt'), 'main');
  writeFileSync(join(added, 'b.txt'), 'added');
  writeFileSync(join(top, 'secret.txt'), 'no');
  const roots: Record<string, string> = { t: main };
  const projects = {
    rootOf: async (id: string) => {
      if (!roots[id]) {
        throw new Error('gone');
      }

      return roots[id];
    },
    foldersOf: async () => ({ folders: [added], missing: [], readOnly: false })
  };

  return {
    top,
    main,
    added,
    roots,
    files: new WorkspaceFiles({
      projects,
      snapshots: { readAt: async () => null },
      workspace: {
        tree: { list: async (root) => listTree(root), folders: async () => ({ path: '/', parent: null, folders: [] }) },
        panel: localPanel,
        git: { changes: async (root) => gitChanges(root) }
      },
      openFolder: () => null
    })
  };
}

test('files are read from the main folder and from an added one, and from nowhere else', async () => {
  const { files, added } = setup();
  const text = async (filePath: string) => Buffer.from((await files.read(filePath, 't')).bytes).toString();
  assert.equal(await text('a.txt'), 'main');
  assert.equal(await text(join(added, 'b.txt')), 'added');
  await assert.rejects(files.read('../secret.txt', 't'));
});

test('a chat whose folder is gone has no files, and reading one says so', async () => {
  const { files } = setup();
  assert.equal(await files.root('gone'), null);
  assert.deepEqual(await files.tree('gone'), []);
  assert.equal(await files.locate('a.txt', 'gone'), null);
  await assert.rejects(files.read('a.txt', 'gone'));
});

test('the tree groups an added folder under its own heading, with absolute paths', async () => {
  const { files, main, added } = setup();
  assert.deepEqual(
    (await files.tree('t')).map((entry) => [entry.path, entry.depth, entry.folder]),
    [
      [main, 0, 'main'],
      ['a.txt', 1, undefined],
      [added, 0, 'added'],
      [join(added, 'b.txt'), 1, undefined]
    ]
  );
});

test('a file can be deleted, but not the folder itself, even when it was opened through a link', async () => {
  const { files, main, added, top, roots } = setup();
  await files.delete('a.txt', 't');
  assert.equal(existsSync(join(main, 'a.txt')), false);
  await assert.rejects(files.delete('.', 't'));
  await assert.rejects(files.delete(added, 't'));
  symlinkSync(main, join(top, 'link'));
  roots.t = join(top, 'link');
  await assert.rejects(files.delete('.', 't'));
  assert.ok(existsSync(main) && existsSync(added));
});
