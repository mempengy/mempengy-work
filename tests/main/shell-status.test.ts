import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompositeBackend, FilesystemBackend } from 'deepagents';
import { withPipefail } from '../../src/main/sandbox/pipefail';
import { exitNote, shellTools } from '../../src/main/agent/tools/shell-tools';
import { ToolMessage } from '@langchain/core/messages';
import { ProjectBackend } from '../../src/main/agent/project-backend';

const sh = (command: string) => spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' });

/** Whether `/bin/sh` knows `pipefail`: macOS's does, Debian's `dash` does not, and there the guard has to leave the command alone. */
const hasPipefail = sh('set -o pipefail').status === 0;

test('a failing command in a pipeline fails the pipeline, and a plain command is unchanged', () => {
  assert.equal(sh('false | cat').status, 0, 'by default the status is the last command, which is the problem');
  assert.equal(sh(withPipefail('echo hi | cat')).status, 0);
  assert.equal(sh(withPipefail('echo hi | cat')).stdout, 'hi\n');
  assert.equal(sh(withPipefail('echo "a b" && exit 3')).status, 3);
  if (hasPipefail) {
    assert.notEqual(sh(withPipefail('false | cat')).status, 0);
    // The user's own $? after a pipeline is the real status too.
    assert.equal(sh(withPipefail('false | cat; echo "exit=$?"')).stdout.trim(), 'exit=1');
  } else {
    assert.equal(sh(withPipefail('false | cat')).status, 0, 'a shell without pipefail runs the command as it was');
  }
});

test('a shell that refuses pipefail still runs the command', () => {
  // Stand-in for a sh without it (an option it does not know): the guard must not end the command.
  const result = spawnSync('/bin/sh', ['-c', withPipefail('echo still runs').replaceAll('pipefail', 'nosuchoption')], { encoding: 'utf8' });
  assert.equal(result.stdout.trim(), 'still runs');
});

test('exit notes: 141 is explained as a cut-off pipe, not reported as a plain failure', () => {
  assert.match(exitNote(0), /succeeded with exit code 0/);
  assert.match(exitNote(2), /failed with exit code 2/);
  assert.match(exitNote(141), /cut off/);
  assert.doesNotMatch(exitNote(141), /failed/);
});

test('bash keeps its text response and exposes the real command outcome as an artifact', async () => {
  const bash = shellTools({
    networkApprovals: { isAllowed: () => false },
    sandboxManager: {
      async execute() {
        return { output: 'suite failed', exitCode: 2, truncated: true, sandboxed: true };
      }
    } as never,
    getSandboxSettings: () => ({ enabled: true, network: false }),
    rootOf: () => '/work'
  })[0];

  const plain = await bash.invoke({ command: 'npm test' }, { configurable: { workspace: '/work' } } as never);
  assert.equal(typeof plain, 'string');
  const message = (await bash.invoke({ command: 'npm test' }, {
    configurable: { workspace: '/work' },
    toolCall: { id: 'call-1', name: 'bash', args: { command: 'npm test' } }
  } as never)) as unknown as ToolMessage;

  assert.ok(ToolMessage.isInstance(message));
  assert.match(String(message.content), /suite failed/);
  assert.match(String(message.content), /failed with exit code 2/);
  assert.deepEqual(message.artifact, {
    shellOutcome: { exitCode: 2, truncated: true, cancelled: false, executed: true, unsandboxed: false }
  });
  assert.equal(JSON.stringify(message.artifact).includes('npm test'), false);
});

test("the project listing hides the app's own routes, which stay readable", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-ls-'));
  const spill = mkdtempSync(join(tmpdir(), 'project-spill-'));
  const routes = {
    '/conversation_history/': new FilesystemBackend({ rootDir: spill, virtualMode: true }),
    '/skills/user/': new FilesystemBackend({ rootDir: spill, virtualMode: true })
  };
  const plain = await new CompositeBackend(new FilesystemBackend({ rootDir: dir, virtualMode: true }), routes).ls('/');
  assert.ok(
    plain.files!.some((file) => file.path.startsWith('/conversation_history')),
    'the stock backend lists the routes, which is what we hide'
  );
  const mine = await new ProjectBackend(new FilesystemBackend({ rootDir: dir, virtualMode: true }), routes).ls('/');
  assert.deepEqual(mine.files, []);
});
