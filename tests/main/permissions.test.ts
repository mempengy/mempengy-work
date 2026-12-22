import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interruptFor, shellNeedsApproval } from '../../src/main/agent/permissions';
import { allowChatNetwork } from '../../src/main/agent/shell-network-approval';

const on = { enabled: true, network: false };

test('a sandboxed command with no network runs without asking', () => {
  assert.equal(shellNeedsApproval(on, { command: 'ls' } as never, 't1'), false);
});

test('leaving the sandbox always asks', () => {
  assert.equal(shellNeedsApproval(on, { unsandboxed: true }, 't1'), true);
  assert.equal(shellNeedsApproval({ enabled: false, network: false }, {}, 't1'), true);
});

test('network asks unless settings or the chat already allow it', () => {
  assert.equal(shellNeedsApproval(on, { network: true }, 't2'), true);
  assert.equal(shellNeedsApproval({ enabled: true, network: true }, { network: true }, 't2'), false);
  allowChatNetwork('t3');
  assert.equal(shellNeedsApproval(on, { network: true }, 't3'), false);
});

test('edits mode gates shell calls with a predicate; ask mode always asks; auto never', () => {
  const edits = interruptFor('edits', { external: [], sandbox: on });
  assert.equal(typeof edits.bash.when, 'function');
  assert.equal(edits.bash.when?.({ toolCall: { args: { unsandboxed: true } }, runtime: {} }), true);
  assert.equal(edits.bash_start.when?.({ toolCall: { args: {} }, runtime: { configurable: { thread_id: 'x' } } }), false);
  assert.equal(interruptFor('ask', { external: [], sandbox: on }).bash.when?.({ toolCall: { args: { command: 'ls' } }, runtime: {} }), true);
  assert.deepEqual(interruptFor('auto', { external: [], sandbox: on }), {});
});

test('a call that plan mode refuses does not ask; MCP tools ask in plan mode even in auto', () => {
  const planning = (id: string) => id === 'p';
  const req = (id: string, args: object) => ({ toolCall: { args }, runtime: { configurable: { thread_id: id } } });
  const ask = interruptFor('ask', { external: ['slack_post'], sandbox: on, allowed: () => [], chat: 'code', isPlanning: planning });
  assert.equal(ask.write_file.when?.(req('p', {})), false);
  assert.equal(ask.write_file.when?.(req('q', {})), true);
  assert.equal(ask.bash.when?.(req('p', { command: 'ls' })), true);
  assert.equal(ask.bash.when?.(req('p', { command: 'rm -rf x' })), false);
  assert.equal(ask.bash.when?.(req('p', { command: 'ls', unsandboxed: true })), false);
  const auto = interruptFor('auto', { external: ['slack_post'], sandbox: on, allowed: () => [], chat: 'code', isPlanning: planning });
  assert.deepEqual(Object.keys(auto), ['slack_post']);
  assert.equal(auto.slack_post.when?.(req('p', {})), true);
  assert.equal(auto.slack_post.when?.(req('q', {})), false);
});
