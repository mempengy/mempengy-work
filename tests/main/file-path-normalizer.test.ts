import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeFilePath } from '../../src/main/agent/file-path-normalizer';
import { GuardedFilesystemBackend } from '../../src/main/agent/guarded-backend';

const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'norm-')));
const folders = ['/other/added'];

test('a virtual path is left as it is', () => {
  assert.equal(normalizeFilePath(workspace, folders, '/src/a.ts'), '/src/a.ts');
  assert.equal(normalizeFilePath(workspace, folders, '/skills/user/x'), '/skills/user/x');
});

test('the workspace real path is mapped to the virtual root', () => {
  assert.equal(normalizeFilePath(workspace, folders, `${workspace}/CLAUDE.md`), '/CLAUDE.md');
  assert.equal(normalizeFilePath(workspace, folders, workspace), '/');
});

test('relative paths get a leading slash', () => {
  assert.equal(normalizeFilePath(workspace, folders, 'src'), '/src');
  assert.equal(normalizeFilePath(workspace, folders, './src/a.ts'), '/src/a.ts');
  assert.equal(normalizeFilePath(workspace, folders, '.'), '/');
});

test('.. is resolved only while it stays inside the workspace', () => {
  assert.equal(normalizeFilePath(workspace, folders, '/src/../docs/a.md'), '/docs/a.md');
  assert.equal(normalizeFilePath(workspace, folders, '/src/../../CLAUDE.md'), '/src/../../CLAUDE.md');
});

test('a path in an added folder is not touched', () => {
  assert.equal(normalizeFilePath(workspace, folders, '/other/added/a.ts'), '/other/added/a.ts');
});

test('listing a folder that does not exist is an error, not an empty folder', async () => {
  mkdirSync(join(workspace, 'src'));
  writeFileSync(join(workspace, 'src', 'a.ts'), 'x');
  const backend = new GuardedFilesystemBackend({ rootDir: workspace, virtualMode: true });
  const missing = await backend.ls('/nope');
  assert.ok(missing.error, 'a missing folder is reported');
  const present = await backend.ls('/src');
  assert.equal(present.error, undefined);
});
