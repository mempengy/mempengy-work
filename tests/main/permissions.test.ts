import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolsWithEffect } from '../../src/shared/policy';
import { interruptFor } from '../../src/main/agent/permissions';
import { NetworkApprovals } from '../../src/main/agent/network-approvals';

const on = { enabled: true, network: false };

/** Whether `edits` mode asks before this shell call. */
const asksInEdits = (sandbox: typeof on, args: object, { threadId = 't1', callId = 'c1', approvals = new NetworkApprovals() } = {}) =>
  interruptFor('edits', { sandbox, networkApprovals: approvals }).bash.when?.({
    toolCall: { id: callId, args },
    runtime: { configurable: { thread_id: threadId } }
  });

test('a sandboxed command with no network runs without asking', () => {
  assert.equal(asksInEdits(on, { command: 'ls' }), false);
});

test('leaving the sandbox always asks', () => {
  assert.equal(asksInEdits(on, { command: 'ls', unsandboxed: true }), true);
  assert.equal(asksInEdits({ enabled: false, network: false }, { command: 'npm test' }), true);
});

test('network asks unless settings or the chat already allow it', () => {
  const approvals = new NetworkApprovals();
  const curl = { command: 'curl a', network: true };
  assert.equal(asksInEdits(on, curl, { approvals }), true);
  assert.equal(asksInEdits({ enabled: true, network: true }, curl), false);
  approvals.allow('t1');
  assert.equal(asksInEdits(on, curl, { approvals, callId: 'c2' }), false);
  assert.equal(asksInEdits(on, curl, { approvals, callId: 'c1' }), true, 'a call that was waiting is still picked when the run resumes');
  assert.equal(asksInEdits(on, curl, { approvals, threadId: 't2', callId: 'c2' }), true, 'another chat was not allowed');
});

test('asking whether a call needs an OK records nothing, and a deleted chat leaves nothing behind', () => {
  const approvals = new NetworkApprovals();
  assert.equal(approvals.needsApproval('t1', 'c1'), true);
  approvals.allow('t1');
  assert.equal(approvals.needsApproval('t1', 'c1'), false, 'the first check held nothing');
  approvals.hold('t1', 'c1');
  assert.equal(approvals.needsApproval('t1', 'c1'), true);
  approvals.forget('t1');
  assert.equal(approvals.isAllowed('t1'), false);
  approvals.allow('t1');
  assert.equal(approvals.needsApproval('t1', 'c1'), false);
});

test('edits mode gates shell calls with a predicate; ask mode always asks; auto never', () => {
  const edits = interruptFor('edits', { external: [], sandbox: on });
  assert.equal(typeof edits.bash.when, 'function');
  assert.equal(edits.bash.when?.({ toolCall: { args: { unsandboxed: true } }, runtime: {} }), true);
  assert.equal(edits.bash_start.when?.({ toolCall: { args: {} }, runtime: { configurable: { thread_id: 'x' } } }), false);
  assert.equal(interruptFor('ask', { external: [], sandbox: on }).bash.when?.({ toolCall: { args: { command: 'ls' } }, runtime: {} }), true);
  assert.deepEqual(Object.keys(interruptFor('auto', { external: [], sandbox: on })), toolsWithEffect('install'));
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
  assert.deepEqual(Object.keys(auto), [...toolsWithEffect('install'), 'slack_post']);
  assert.equal(auto.slack_post.when?.(req('p', {})), true);
  assert.equal(auto.slack_post.when?.(req('q', {})), false);
});
