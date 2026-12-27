import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { documentTools } from '@mempengy/core/agent/tools/doc-tools';
import { editTools } from '@mempengy/core/agent/tools/edit-tools';
import type { Workspace } from '@mempengy/core/workspace';

export type Invoker = { invoke: (input: unknown, config: unknown) => Promise<string> };

/** The file tools, with the files they read and change given to them: the same cases run against the local workspace and the remote one. */
export function defineToolsSuite(label: string, filesOf: Workspace['files']): void {
  const test = (name: string, fn: () => void | Promise<void>) => nodeTest(`${label}: ${name}`, fn);
  const readDocument = documentTools(filesOf)[0] as unknown as Invoker;
  const multiEdit = editTools(filesOf)[0] as unknown as Invoker;

  const folder = () => mkdtempSync(join(tmpdir(), 'workspace-tools-'));

  async function slideDeck(text: string): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('ppt/slides/slide1.xml', `<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`);

    return zip.generateAsync({ type: 'nodebuffer' });
  }

  test('read_document reads a document in the folder and in an added folder, through the workspace', async () => {
    const main = folder();
    const added = folder();
    writeFileSync(join(main, 'deck.pptx'), await slideDeck('Main deck'));
    writeFileSync(join(added, 'other.pptx'), await slideDeck('Added deck'));

    assert.match(await readDocument.invoke({ path: '/deck.pptx' }, { configurable: { workspace: main } }), /Main deck/);
    assert.match(await readDocument.invoke({ path: `${added}/other.pptx` }, { configurable: { workspace: main, folders: [added] } }), /Added deck/);
  });

  test('read_document says so when there is no such file, or the path leaves the folder', async () => {
    const main = folder();
    const config = { configurable: { workspace: main } };

    assert.match(await readDocument.invoke({ path: 'missing.pptx' }, config), /^Error: No file at missing\.pptx/);
    assert.match(await readDocument.invoke({ path: '../escape.pptx' }, config), /^Error: That path is outside the folder you are working in\./);
    assert.match(await readDocument.invoke({ path: 'notes.txt' }, config), /Supported files/);
  });

  test('multi_edit edits a file in an added folder by its absolute path, and refuses it when the folder is read-only', async () => {
    const main = folder();
    const added = folder();
    writeFileSync(join(added, 'a.txt'), 'one two');
    const edit = { path: `${added}/a.txt`, edits: [{ old_string: 'one', new_string: '1' }] };

    const refused = await multiEdit.invoke(edit, { configurable: { workspace: main, folders: [added], readOnlyFolders: true } });
    assert.match(refused, /read-only/);
    assert.equal(readFileSync(join(added, 'a.txt'), 'utf8'), 'one two');

    const done = await multiEdit.invoke(edit, { configurable: { workspace: main, folders: [added] } });
    assert.match(done, /Applied 1 edit/);
    assert.equal(readFileSync(join(added, 'a.txt'), 'utf8'), '1 two');
  });

  test('multi_edit refuses a file that changed since the chat read it, before it looks at the edits', async () => {
    const main = folder();
    writeFileSync(join(main, 'f.txt'), 'before');
    const files = filesOf({ workspace: main });
    await files.read('/f.txt');
    writeFileSync(join(main, 'f.txt'), 'changed by someone else');

    assert.match((await files.checkFresh('/f.txt')) ?? '', /changed since you last read it/);
    const out = await multiEdit.invoke({ path: '/f.txt', edits: [{ old_string: 'before', new_string: 'after' }] }, { configurable: { workspace: main } });

    assert.match(out, /changed since you last read it/);
    assert.equal(readFileSync(join(main, 'f.txt'), 'utf8'), 'changed by someone else');
  });

  test('a file the chat has not read yet is fresh', async () => {
    const main = folder();
    writeFileSync(join(main, 'f.txt'), 'x');

    assert.equal(await filesOf({ workspace: main }).checkFresh('/f.txt'), null);
  });

  test('read_document turns away a file that is too big without reading it, and a link out of the folder', async () => {
    const main = folder();
    const outside = folder();
    writeFileSync(join(main, 'big.pdf'), Buffer.alloc(30_000_001));
    mkdirSync(join(outside, 'x'));
    writeFileSync(join(outside, 'x', 'secret.pptx'), await slideDeck('Secret'));
    symlinkSync(outside, join(main, 'link'));
    const config = { configurable: { workspace: main } };

    assert.match(await readDocument.invoke({ path: 'big.pdf' }, config), /larger than 30 MB/);
    assert.match(await readDocument.invoke({ path: 'link/x/secret.pptx' }, config), /^Error: That path is outside the folder you are working in\./);
  });

  test('stat tells the size of a file, a folder, and nothing', async () => {
    const main = folder();
    writeFileSync(join(main, 'f.txt'), 'abc');
    mkdirSync(join(main, 'dir'));
    const files = filesOf({ workspace: main });

    assert.deepEqual(await files.stat('/f.txt'), { size: 3, isDirectory: false });
    const directory = await files.stat('/dir');

    assert.equal(directory?.isDirectory, true);
    assert.equal(await files.stat('/missing.txt'), null);
    await assert.rejects(files.stat('/../x'), /traversal/);
  });
}
