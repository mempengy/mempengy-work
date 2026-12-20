import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyEdits, editTools } from '../../src/main/agent/edit-tools'
import { GuardedFilesystemBackend } from '../../src/main/agent/guarded-backend'
import { inWorkspace } from '../../src/main/agent/workspace-path'

const multi = editTools()[0] as unknown as { invoke: (i: unknown, c: unknown) => Promise<string> }
const cfg = (workspace: string) => ({ configurable: { workspace } })

test('edits apply in order, each to the result of the one before', () => {
  const r = applyEdits('a b c', [{ old_string: 'a', new_string: 'x' }, { old_string: 'x b', new_string: 'y' }])
  assert.deepEqual(r, { text: 'y c', replaced: 2 })
})

test('a missing or ambiguous match fails the whole call and names the edit', () => {
  assert.throws(() => applyEdits('a a', [{ old_string: 'a', new_string: 'b' }]), /Edit 1: old_string appears 2 times/)
  assert.throws(() => applyEdits('a', [{ old_string: 'a', new_string: 'b' }, { old_string: 'zzz', new_string: 'c' }]), /Edit 2: old_string was not found/)
  assert.equal(applyEdits('a a', [{ old_string: 'a', new_string: 'b', replace_all: true }]).text, 'b b')
})

test('multi_edit writes nothing when one edit fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-'))
  writeFileSync(join(dir, 'f.ts'), 'one two')
  const out = await multi.invoke({ path: '/f.ts', edits: [{ old_string: 'one', new_string: '1' }, { old_string: 'nope', new_string: 'x' }] }, cfg(dir))
  assert.match(out, /^Error: Edit 2/)
  assert.equal(readFileSync(join(dir, 'f.ts'), 'utf8'), 'one two')
})

test('multi_edit changes the file and reports it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-'))
  writeFileSync(join(dir, 'f.ts'), 'one two')
  const out = await multi.invoke({ path: 'f.ts', edits: [{ old_string: 'one', new_string: '1' }, { old_string: 'two', new_string: '2' }] }, cfg(dir))
  assert.match(out, /Applied 2 edits/)
  assert.equal(readFileSync(join(dir, 'f.ts'), 'utf8'), '1 2')
})

test('paths outside the workspace and inside .git are refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-'))
  const other = mkdtempSync(join(tmpdir(), 'other-'))
  writeFileSync(join(other, 'secret'), 's')
  symlinkSync(other, join(dir, 'link'))
  assert.throws(() => inWorkspace(dir, '../x'), /outside the workspace/)
  assert.throws(() => inWorkspace(dir, '/link/secret'), /outside the workspace/)
  assert.throws(() => inWorkspace(dir, '/.git/config'), /\.git/)
  assert.match(await multi.invoke({ path: '/../x', edits: [{ old_string: 'a', new_string: 'b' }] }, cfg(dir)), /^Error: .*outside/)
})

test('a file the user changed after the agent read it is not overwritten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-'))
  const file = join(dir, 'f.ts')
  writeFileSync(file, 'let a = 1')
  const backend = new GuardedFilesystemBackend({ rootDir: dir, virtualMode: true })
  await backend.read('/f.ts')
  writeFileSync(file, 'let a = 1 // user note')
  utimesSync(file, new Date(), new Date(Date.now() + 5000))
  const edited = await backend.edit('/f.ts', 'a = 1', 'a = 2')
  assert.match(String(edited.error), /changed since you last read it/)
  assert.match(await multi.invoke({ path: '/f.ts', edits: [{ old_string: 'a = 1', new_string: 'a = 2' }] }, cfg(dir)), /changed since you last read it/)
  assert.equal(readFileSync(file, 'utf8'), 'let a = 1 // user note')
  await backend.read('/f.ts')
  assert.equal((await backend.edit('/f.ts', 'a = 1', 'a = 2')).error, undefined)
  assert.equal(readFileSync(file, 'utf8'), 'let a = 2 // user note')
})
