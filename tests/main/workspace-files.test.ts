import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceFiles } from '../../src/main/workspace-files';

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
    rootOf: (id: string) => {
      if (!roots[id]) {
        throw new Error('gone');
      }

      return roots[id];
    },
    foldersOf: () => ({ folders: [added], missing: [], readOnly: false })
  };

  return { top, main, added, roots, files: new WorkspaceFiles({ projects, snapshots: { readAt: async () => null }, openFolder: () => null }) };
}

test('files are read from the main folder and from an added one, and from nowhere else', () => {
  const { files, added } = setup();
  const text = (filePath: string) => Buffer.from(files.read(filePath, 't').bytes).toString();
  assert.equal(text('a.txt'), 'main');
  assert.equal(text(join(added, 'b.txt')), 'added');
  assert.throws(() => files.read('../secret.txt', 't'));
});

test('a chat whose folder is gone has no files, and reading one says so', () => {
  const { files } = setup();
  assert.equal(files.root('gone'), null);
  assert.deepEqual(files.tree('gone'), []);
  assert.equal(files.locate('a.txt', 'gone'), null);
  assert.throws(() => files.read('a.txt', 'gone'));
});

test('the tree groups an added folder under its own heading, with absolute paths', () => {
  const { files, main, added } = setup();
  assert.deepEqual(
    files.tree('t').map((entry) => [entry.path, entry.depth, entry.folder]),
    [
      [main, 0, 'main'],
      ['a.txt', 1, undefined],
      [added, 0, 'added'],
      [join(added, 'b.txt'), 1, undefined]
    ]
  );
});

test('a file can be deleted, but not the folder itself, even when it was opened through a link', () => {
  const { files, main, added, top, roots } = setup();
  files.delete('a.txt', 't');
  assert.equal(existsSync(join(main, 'a.txt')), false);
  assert.throws(() => files.delete('.', 't'));
  assert.throws(() => files.delete(added, 't'));
  symlinkSync(main, join(top, 'link'));
  roots.t = join(top, 'link');
  assert.throws(() => files.delete('.', 't'));
  assert.ok(existsSync(main) && existsSync(added));
});
