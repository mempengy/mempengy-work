import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isShellFailure } from '@mempengy/core/agent/shell-failure';

const outcome = (shellOutcome: Record<string, unknown>) => ({
  shellOutcome: { exitCode: 0, truncated: false, cancelled: false, executed: true, unsandboxed: false, ...shellOutcome }
});

describe('which commands show as failed in the chat', () => {
  it('shows a command that did not run, or ended with a failing exit code', () => {
    assert.equal(isShellFailure(outcome({ executed: false, exitCode: null })), true);
    assert.equal(isShellFailure(outcome({ exitCode: 1 })), true);
    assert.equal(isShellFailure(outcome({ exitCode: 127 })), true);
  });

  it('does not show a success, a command cut off by head, a stopped command, or a tool with no shell outcome', () => {
    assert.equal(isShellFailure(outcome({ exitCode: 0 })), false);
    assert.equal(isShellFailure(outcome({ exitCode: 141 })), false);
    assert.equal(isShellFailure(outcome({ exitCode: null, cancelled: true })), false);
    assert.equal(isShellFailure(outcome({ exitCode: null })), false);
    assert.equal(isShellFailure(undefined), false);
    assert.equal(isShellFailure({}), false);
  });
});
