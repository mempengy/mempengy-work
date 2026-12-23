import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sensitivePath, inGitDir } from '../../src/shared/sensitive-paths';
import { toolsWithEffect } from '../../src/shared/policy';
import { interruptFor } from '../../src/main/agent/permissions';
import { GuardedFilesystemBackend } from '../../src/main/agent/guarded-backend';

test('files that run as commands or hold secrets are sensitive; ordinary source is not', () => {
  for (const secretPath of [
    '.env',
    '/.env.local',
    'app/.env.production',
    '.github/workflows/ci.yml',
    '.pengy/checks.json',
    'package.json',
    'sub/package.json',
    '.husky/pre-commit',
    '.git/hooks/pre-commit',
    'Makefile',
    '.vscode/tasks.json'
  ]) {
    assert.equal(sensitivePath(secretPath), true, secretPath);
  }

  for (const safePath of ['src/a.ts', 'README.md', 'src/environment.ts', 'docs/.envrc-notes.md', 'package-lock.json']) {
    assert.equal(sensitivePath(safePath), false, safePath);
  }

  assert.equal(sensitivePath(undefined), false);
  assert.equal(inGitDir('/.git/config'), true);
  assert.equal(inGitDir('src/.gitignore'), false);
});

test('in "edits" mode file edits ask only for sensitive paths; "ask" mode asks for all; "auto" none', () => {
  const edits = interruptFor('edits');
  const req = (file_path: string) => ({ toolCall: { args: { file_path } }, runtime: {} });
  assert.equal(edits.write_file.when?.(req('src/a.ts')), false);
  assert.equal(edits.write_file.when?.(req('.env')), true);
  assert.equal(edits.edit_file.when?.(req('/package.json')), true);
  assert.equal(edits.multi_edit.when?.({ toolCall: { args: { path: '.github/workflows/x.yml' } }, runtime: {} }), true);
  assert.equal(interruptFor('ask').write_file.when, undefined);
  assert.deepEqual(Object.keys(interruptFor('auto')), toolsWithEffect('install'));
});

test('the file backend never writes inside .git, even in auto mode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  mkdirSync(join(dir, '.git/hooks'), { recursive: true });
  const backend = new GuardedFilesystemBackend({ rootDir: dir, virtualMode: true });
  const writeResult = await backend.write('/.git/hooks/pre-commit', 'echo pwned');
  assert.match(String(writeResult.error), /inside \.git/);
  const e = await backend.edit('/.git/config', 'a', 'b');
  assert.match(String(e.error), /inside \.git/);
  assert.equal(((await backend.write('/ok.txt', 'hi')) as { error?: string }).error, undefined);
});
