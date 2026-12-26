import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyEdits, editTools } from '../../src/main/agent/tools/edit-tools';
import { GuardedFilesystemBackend } from '../../src/main/agent/guarded-backend';
import { inWorkspace } from '../../src/main/agent/workspace-path';

const multi = editTools()[0] as unknown as { invoke: (input: unknown, config: unknown) => Promise<string> };
const cfg = (workspace: string) => ({ configurable: { workspace } });

test('edits apply in order, each to the result of the one before', () => {
  const result = applyEdits('a b c', [
    { old_string: 'a', new_string: 'x' },
    { old_string: 'x b', new_string: 'y' }
  ]);
  assert.deepEqual(result, { text: 'y c', replaced: 2 });
});

test('a missing or ambiguous match fails the whole call and names the edit', () => {
  assert.throws(() => applyEdits('a a', [{ old_string: 'a', new_string: 'b' }]), /Edit 1: old_string appears 2 times/);
  assert.throws(
    () =>
      applyEdits('a', [
        { old_string: 'a', new_string: 'b' },
        { old_string: 'zzz', new_string: 'c' }
      ]),
    /Edit 2: old_string was not found/
  );
  assert.equal(applyEdits('a a', [{ old_string: 'a', new_string: 'b', replace_all: true }]).text, 'b b');
});

test('multi_edit writes nothing when one edit fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-'));
  writeFileSync(join(dir, 'f.ts'), 'one two');
  const out = await multi.invoke(
    {
      path: '/f.ts',
      edits: [
        { old_string: 'one', new_string: '1' },
        { old_string: 'nope', new_string: 'x' }
      ]
    },
    cfg(dir)
  );
  assert.match(out, /^Error: Edit 2/);
  assert.equal(readFileSync(join(dir, 'f.ts'), 'utf8'), 'one two');
});

test('multi_edit changes the file and reports it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-'));
  writeFileSync(join(dir, 'f.ts'), 'one two');
  const out = await multi.invoke(
    {
      path: 'f.ts',
      edits: [
        { old_string: 'one', new_string: '1' },
        { old_string: 'two', new_string: '2' }
      ]
    },
    cfg(dir)
  );
  assert.match(out, /Applied 2 edits/);
  assert.equal(readFileSync(join(dir, 'f.ts'), 'utf8'), '1 2');
});

test('a LangChain call envelope receives an error ToolMessage with the original id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-call-'));
  const result = await multi.invoke(
    {
      type: 'tool_call',
      id: 'fixed-call-id',
      name: 'multi_edit',
      args: { path: 'missing.ts', edits: [{ old_string: 'a', new_string: 'b' }] }
    } as never,
    cfg(dir)
  );
  assert.equal((result as { tool_call_id?: string }).tool_call_id, 'fixed-call-id');
  assert.equal((result as { status?: string }).status, 'error');
  assert.match(String((result as { content?: unknown }).content), /^Error: .{3,}/);
});

test('without a workspace the tool reports the plain error string', async () => {
  const out = await multi.invoke({ path: 'missing.ts', edits: [{ old_string: 'a', new_string: 'b' }] }, {});
  assert.equal(out, 'Error: This chat has no working folder.');
});

test('a read-only added root refuses the edit and leaves bytes unchanged', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'edit-root-'));
  const added = mkdtempSync(join(tmpdir(), 'edit-added-'));
  const file = join(added, 'f.ts');
  writeFileSync(file, 'before');
  const out = await multi.invoke(
    { path: file, edits: [{ old_string: 'before', new_string: 'after' }] },
    { configurable: { workspace, folders: [added], readOnlyFolders: true } }
  );
  assert.match(String(out), /read-only/);
  assert.equal(readFileSync(file, 'utf8'), 'before');
});

test('paths outside the workspace and inside .git are refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-'));
  const other = mkdtempSync(join(tmpdir(), 'other-'));
  writeFileSync(join(other, 'secret'), 's');
  symlinkSync(other, join(dir, 'link'));
  assert.throws(() => inWorkspace(dir, '../x'), /outside the workspace/);
  assert.throws(() => inWorkspace(dir, '/link/secret'), /outside the workspace/);
  assert.throws(() => inWorkspace(dir, '/.git/config'), /\.git/);
  assert.match(await multi.invoke({ path: '/../x', edits: [{ old_string: 'a', new_string: 'b' }] }, cfg(dir)), /^Error: .*outside/);
});

test('a file the user changed after the agent read it is not overwritten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-'));
  const file = join(dir, 'f.ts');
  writeFileSync(file, 'let a = 1');
  const backend = new GuardedFilesystemBackend({ rootDir: dir, virtualMode: true });
  await backend.read('/f.ts');
  writeFileSync(file, 'let a = 1 // user note');
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  const edited = await backend.edit('/f.ts', 'a = 1', 'a = 2');
  assert.match(String(edited.error), /changed since you last read it/);
  assert.match(await multi.invoke({ path: '/f.ts', edits: [{ old_string: 'a = 1', new_string: 'a = 2' }] }, cfg(dir)), /changed since you last read it/);
  assert.equal(readFileSync(file, 'utf8'), 'let a = 1 // user note');
  await backend.read('/f.ts');
  const edit = await backend.edit('/f.ts', 'a = 1', 'a = 2');
  assert.equal(edit.error, undefined);
  assert.equal(readFileSync(file, 'utf8'), 'let a = 2 // user note');
});

test('duplicate match errors report the 1-based line numbers', async () => {
  assert.throws(() => applyEdits('foo\nbar\nfoo\nbaz\nfoo\n', [{ old_string: 'foo', new_string: 'x' }]), /appears 3 times \(at lines 1, 3, 5\)/);
  const dir = mkdtempSync(join(tmpdir(), 'edit-dup-'));
  writeFileSync(join(dir, 'd.ts'), 'dup()\nother()\ndup()\n');
  const backend = new GuardedFilesystemBackend({ rootDir: dir, virtualMode: true });
  await backend.read('/d.ts');
  const response = await backend.edit('/d.ts', 'dup()', 'ok()');
  assert.match(String(response.error), /at lines 1, 3/);
});

test('unpaged reads on large files are capped with an offset and limit hint, while paged reads work', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'read-cap-'));
  const body = `${Array.from({ length: 400 }, (_, i) => `const line${i + 1} = ${i + 1}`).join('\n')}\n`;
  writeFileSync(join(dir, 'big.ts'), body);
  const backend = new GuardedFilesystemBackend({ rootDir: dir, virtualMode: true });
  const unpaged = await backend.read('/big.ts');
  assert.match(String(unpaged.content), /File has 400 lines; showing lines 1-250/);
  assert.match(String(unpaged.content), /read_file with offset and limit/);
  assert.doesNotMatch(String(unpaged.content), /symbols\(/);
  assert.doesNotMatch(String(unpaged.content), /const line350 = 350/);
  const paged = await backend.read('/big.ts', 340, 20);
  assert.match(String(paged.content), /const line350 = 350/);
  assert.doesNotMatch(String(paged.content), /File has 400 lines/);
});
