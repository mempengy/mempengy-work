import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ensureWorkspaceFolder, folderOfCall } from '@mempengy/core/workspace/remote/workspace-folder';

describe('which folder a call is about', () => {
  it('is the folder of a command or a job, and the scope of a files call', () => {
    assert.equal(folderOfCall('exec.execute', [{}, '/work/a'], undefined), '/work/a');
    assert.equal(folderOfCall('jobs.start', ['chat', '/work/b', 'cmd'], undefined), '/work/b');
    assert.equal(folderOfCall('files.read', [], { workspace: '/work/c' }), '/work/c');
    assert.equal(folderOfCall('files.ls', [], undefined), undefined);
  });

  it('is nothing for the other calls, so they never make a folder', () => {
    for (const operation of ['git.state', 'search.text', 'jobs.list', 'jobs.output', 'context.checks', 'tree.list']) {
      assert.equal(folderOfCall(operation, ['x', '/work/d'], { workspace: '/work/e' }), undefined, operation);
    }
  });
});

describe('making a missing folder', () => {
  const parent = () => mkdtempSync(join(tmpdir(), 'ensure-'));

  it('makes a missing absolute folder with its parents, once', () => {
    const folder = join(parent(), 'x', 'y', 'z');
    ensureWorkspaceFolder(folder);
    ensureWorkspaceFolder(folder);
    assert.equal(existsSync(folder), true);
  });

  it('ignores what is not an absolute path to something missing', () => {
    const before = process.cwd();
    for (const value of [undefined, null, 5, '', 'relative/path', './also/relative', {}, ['/tmp/array']]) {
      assert.doesNotThrow(() => ensureWorkspaceFolder(value));
    }

    assert.equal(existsSync(join(before, 'relative')), false);
    assert.equal(existsSync(join(before, 'also')), false);
  });

  it('does not touch the root, and does not throw where it has no permission', () => {
    assert.doesNotThrow(() => ensureWorkspaceFolder('/'));
    // Under the kernel's folders nothing is tried (Node's recursive mkdir can loop there), so this returns at once.
    for (const folder of ['/proc/not-allowed/here', '/sys/x/y', '/dev/x/y', '/proc']) {
      assert.doesNotThrow(() => ensureWorkspaceFolder(folder), folder);
    }

    // A file where a parent folder is needed: making the folder fails, and that is not thrown.
    const file = join(parent(), 'a-file');
    writeFileSync(file, 'x');
    assert.doesNotThrow(() => ensureWorkspaceFolder(join(file, 'inside')));
    assert.equal(existsSync(join(file, 'inside')), false);
  });
});
