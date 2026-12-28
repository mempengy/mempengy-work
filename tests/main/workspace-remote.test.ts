import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { defineWorkspaceSuite, makeRemoteWorkspace, UNSANDBOXED } from '../support/workspace-suite';

defineWorkspaceSuite('remote', () => makeRemoteWorkspace());

describe('a project folder the computer does not have yet', () => {
  it('is made on the computer, so a command runs there instead of failing with spawn ENOENT', async () => {
    const fixture = makeRemoteWorkspace();
    const missing = join(mkdtempSync(join(tmpdir(), 'missing-')), 'projects', 'p1', 'files');
    try {
      assert.equal(existsSync(missing), false);
      const result = await fixture.workspace.exec.execute({ command: 'echo made', cwd: missing, env: {} }, missing, UNSANDBOXED);

      assert.equal(result.exitCode, 0, result.output);
      assert.match(result.output, /made/);
      assert.equal(existsSync(missing), true);
    } finally {
      fixture.close();
    }
  });
});

describe('making the folder on the computer is careful', () => {
  const nameOf = () => join(mkdtempSync(join(tmpdir(), 'careful-')), 'a', 'b');

  it('makes it for a files call and for a background job, not only for a command', async () => {
    const fixture = makeRemoteWorkspace();
    const forFiles = nameOf();
    const forJob = nameOf();
    try {
      await fixture.workspace.files({ workspace: forFiles } as never).ls('.');
      assert.equal(existsSync(forFiles), true);

      await fixture.workspace.jobs.start('chat-1', forJob, 'true', {});
      assert.equal(existsSync(forJob), true);
    } finally {
      fixture.close();
    }
  });

  it('leaves a folder that is there alone, and makes nothing for a relative path', async () => {
    const fixture = makeRemoteWorkspace();
    const marker = join(fixture.folder, 'keep.txt');
    writeFileSync(marker, 'kept');
    try {
      await fixture.workspace.exec.execute({ command: 'true', cwd: fixture.folder, env: {} }, fixture.folder, UNSANDBOXED);
      assert.equal(readFileSync(marker, 'utf8'), 'kept');

      await fixture.workspace.exec.execute({ command: 'true', cwd: fixture.folder, env: {} }, 'relative/never-made', UNSANDBOXED).catch(() => undefined);
      assert.equal(existsSync(join(process.cwd(), 'relative')), false);
    } finally {
      fixture.close();
    }
  });

  it('still says what went wrong when the folder cannot be made', async () => {
    const fixture = makeRemoteWorkspace();
    const blocker = join(mkdtempSync(join(tmpdir(), 'blocked-')), 'file');
    writeFileSync(blocker, 'a file where a folder is needed');
    const impossible = join(blocker, 'inside');
    try {
      const outcome = await fixture.workspace.exec.execute({ command: 'true', cwd: impossible, env: {} }, impossible, UNSANDBOXED).then(
        (result) => `exit ${result.exitCode}: ${result.output}`,
        (failure: Error) => failure.message
      );

      assert.notEqual(outcome, 'exit 0: ', 'the command did not quietly succeed in a folder that is not there');
      assert.equal(existsSync(impossible), false);
    } finally {
      fixture.close();
    }
  });
});

describe('browsing folders through the remote workspace', () => {
  it('lists the computer’s folders the way the computer sees them, as plain data', async () => {
    const fixture = makeRemoteWorkspace();
    try {
      mkdirSync(join(fixture.folder, 'beta'));
      mkdirSync(join(fixture.folder, 'alpha'));
      mkdirSync(join(fixture.folder, '.hidden'));
      writeFileSync(join(fixture.folder, 'file.txt'), 'x');

      const listing = await fixture.workspace.tree.folders(fixture.folder);
      assert.deepEqual(listing, { path: fixture.folder, parent: dirname(fixture.folder), folders: ['alpha', 'beta'] });
    } finally {
      fixture.close();
    }
  });
});
