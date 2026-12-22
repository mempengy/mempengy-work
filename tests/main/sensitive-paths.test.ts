import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sensitivePath, inGitDir } from '../../src/shared/sensitive-paths';
import { interruptFor } from '../../src/main/agent/permissions';
import { GuardedFilesystemBackend } from '../../src/main/agent/guarded-backend';

test('files that run as commands or hold secrets are sensitive; ordinary source is not', () => {
  for (const p of [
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
    assert.equal(sensitivePath(p), true, p);
  }

  for (const p of ['src/a.ts', 'README.md', 'src/environment.ts', 'docs/.envrc-notes.md', 'package-lock.json']) {
    assert.equal(sensitivePath(p), false, p);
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
  assert.deepEqual(interruptFor('auto'), {});
});

test('the file backend never writes inside .git, even in auto mode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  mkdirSync(join(dir, '.git/hooks'), { recursive: true });
  const b = new GuardedFilesystemBackend({ rootDir: dir, virtualMode: true });
  const w: any = await b.write('/.git/hooks/pre-commit', 'echo pwned');
  assert.match(String(w.error), /inside \.git/);
  const e: any = await b.edit('/.git/config', 'a', 'b');
  assert.match(String(e.error), /inside \.git/);
  assert.equal(((await b.write('/ok.txt', 'hi')) as any).error, undefined);
});
