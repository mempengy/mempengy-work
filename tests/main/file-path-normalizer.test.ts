import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizedFilePaths, normalizeFilePath } from '@mempengy/core/agent/file-path-normalizer';
import { GuardedFilesystemBackend } from '@mempengy/core/agent/guarded-backend';

const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'norm-')));
const folders = ['/other/added'];

test('a virtual path is left as it is', () => {
  assert.equal(normalizeFilePath(workspace, workspace, folders, '/src/a.ts'), '/src/a.ts');
  assert.equal(normalizeFilePath(workspace, workspace, folders, '/skills/user/x'), '/skills/user/x');
});

test('the workspace real path is mapped to the virtual root', () => {
  assert.equal(normalizeFilePath(workspace, workspace, folders, `${workspace}/CLAUDE.md`), '/CLAUDE.md');
  assert.equal(normalizeFilePath(workspace, workspace, folders, workspace), '/');
});

test('relative paths get a leading slash', () => {
  assert.equal(normalizeFilePath(workspace, workspace, folders, 'src'), '/src');
  assert.equal(normalizeFilePath(workspace, workspace, folders, './src/a.ts'), '/src/a.ts');
  assert.equal(normalizeFilePath(workspace, workspace, folders, '.'), '/');
});

test('.. is resolved only while it stays inside the workspace', () => {
  assert.equal(normalizeFilePath(workspace, workspace, folders, '/src/../docs/a.md'), '/docs/a.md');
  assert.equal(normalizeFilePath(workspace, workspace, folders, '/src/../../CLAUDE.md'), '/src/../../CLAUDE.md');
});

test('a path in an added folder is not touched', () => {
  assert.equal(normalizeFilePath(workspace, workspace, folders, '/other/added/a.ts'), '/other/added/a.ts');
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

test("a file named by the workspace's real path is mapped when the workspace is reached through a link", () => {
  const linked = '/links/work';
  const real = '/real/work';

  assert.equal(normalizeFilePath(linked, real, [], `${real}/src/a.ts`), '/src/a.ts');
  assert.equal(normalizeFilePath(linked, real, [], `${linked}/src/a.ts`), '/src/a.ts');
});

test('the middleware asks the workspace for the real path once and uses it', async () => {
  const asked: string[] = [];
  const middleware = normalizedFilePaths('/links/work', [], {
    realPath: async (path: string) => {
      asked.push(path);

      return '/real/work';
    }
  } as never) as unknown as { wrapToolCall: (request: unknown, next: (request: { toolCall: { args: unknown } }) => Promise<unknown>) => Promise<unknown> };
  const seen: unknown[] = [];
  const next = async (request: { toolCall: { args: unknown } }) => seen.push(request.toolCall.args);
  await middleware.wrapToolCall({ toolCall: { name: 'read_file', args: { file_path: '/real/work/a.ts' } } }, next);
  await middleware.wrapToolCall({ toolCall: { name: 'read_file', args: { file_path: '/real/work/b.ts' } } }, next);

  assert.deepEqual(seen, [{ file_path: '/a.ts' }, { file_path: '/b.ts' }]);
  assert.deepEqual(asked, ['/links/work']);
});
