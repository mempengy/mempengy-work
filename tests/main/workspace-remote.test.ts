import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
