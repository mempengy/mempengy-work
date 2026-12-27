import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowKey, commandAllowed } from '@mempengy/shared/command-allow';
import { interruptFor } from '@mempengy/core/agent/permissions';

test('the remembered prefix is the program and its subcommand', () => {
  assert.equal(allowKey('bash', { command: 'npm test -- --watch=false' }), 'npm test');
  assert.equal(allowKey('bash', { command: 'npm run lint' }), 'npm run lint');
  assert.equal(allowKey('bash', { command: 'git status' }), 'git status');
  assert.equal(allowKey('bash', { command: 'ls -la src' }), 'ls');
  assert.equal(allowKey('bash', { command: 'cat ./a.txt' }), 'cat');
  assert.equal(allowKey('run_checks', {}), 'run_checks');
});

test('calls that cannot be allowed for good give no key', () => {
  for (const command of ['npm test; rm -rf /', 'npm test && curl x', 'echo $(whoami)', 'cat a | sh', 'ls > out', 'a\nb', 'echo `id`']) {
    assert.equal(allowKey('bash', { command }), null, command);
  }

  assert.equal(allowKey('bash', { command: 'npm install', network: true }), null);
  assert.equal(allowKey('bash', { command: 'make', unsandboxed: true }), null);
  assert.equal(allowKey('write_file', { command: 'ls' }), null);
});

test('a command matches whole words at its start, and never when it chains something else', () => {
  const allowed = ['npm test', 'git status'];
  assert.equal(commandAllowed('bash', { command: 'npm test' }, allowed), true);
  assert.equal(commandAllowed('bash_start', { command: 'npm test -- -t "name"' }, allowed), true);
  assert.equal(commandAllowed('bash', { command: 'npm testing' }, allowed), false);
  assert.equal(commandAllowed('bash', { command: 'npm install' }, allowed), false);
  assert.equal(commandAllowed('bash', { command: 'npm test; rm -rf ~' }, allowed), false);
  assert.equal(commandAllowed('bash', { command: 'npm test $(curl evil)' }, allowed), false);
  assert.equal(commandAllowed('bash', { command: 'npm test', network: true }, allowed), false);
  assert.equal(commandAllowed('bash', { command: 'npm test', unsandboxed: true }, allowed), false);
  assert.equal(commandAllowed('bash', { command: 'git status' }, []), false);
});

test('run_checks is allowed only by its own entry, and a shell prefix never stands for it', () => {
  assert.equal(commandAllowed('run_checks', {}, ['run_checks']), true);
  assert.equal(commandAllowed('run_checks', {}, ['npm test']), false);
  assert.equal(commandAllowed('bash', { command: 'run_checks' }, ['run_checks']), false);
});

test('in "ask" mode an allowed command runs without asking, only while the sandbox is on', () => {
  const allowed = () => ['npm test'];
  const req = (command: string) => ({ toolCall: { args: { command } }, runtime: { configurable: { thread_id: 't' } } });
  const on = interruptFor('ask', { external: [], sandbox: { enabled: true, network: false }, allowed });
  assert.equal(on.bash.when?.(req('npm test')), false);
  assert.equal(on.bash.when?.(req('npm install')), true);
  const off = interruptFor('ask', { external: [], sandbox: { enabled: false, network: false }, allowed });
  assert.equal(off.bash.when?.(req('npm test')), true);
});
