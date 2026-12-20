import { test } from 'node:test'
import assert from 'node:assert/strict'
import { interruptFor, shellNeedsApproval } from '../../src/main/agent/permissions'
import { allowChatNetwork } from '../../src/main/agent/chat-network'

const on = { enabled: true, network: false }

test('a sandboxed command with no network runs without asking', () => {
  assert.equal(shellNeedsApproval(on, { command: 'ls' } as any, 't1'), false)
})

test('leaving the sandbox always asks', () => {
  assert.equal(shellNeedsApproval(on, { unsandboxed: true }, 't1'), true)
  assert.equal(shellNeedsApproval({ enabled: false, network: false }, {}, 't1'), true)
})

test('network asks unless settings or the chat already allow it', () => {
  assert.equal(shellNeedsApproval(on, { network: true }, 't2'), true)
  assert.equal(shellNeedsApproval({ enabled: true, network: true }, { network: true }, 't2'), false)
  allowChatNetwork('t3')
  assert.equal(shellNeedsApproval(on, { network: true }, 't3'), false)
})

test('edits mode gates shell calls with a predicate; ask mode always asks; auto never', () => {
  const edits = interruptFor('edits', [], on)
  assert.equal(typeof edits.bash.when, 'function')
  assert.equal(edits.bash.when?.({ toolCall: { args: { unsandboxed: true } }, runtime: {} }), true)
  assert.equal(edits.bash_start.when?.({ toolCall: { args: {} }, runtime: { configurable: { thread_id: 'x' } } }), false)
  assert.equal(interruptFor('ask', [], on).bash.when?.({ toolCall: { args: { command: 'ls' } }, runtime: {} }), true)
  assert.deepEqual(interruptFor('auto', [], on), {})
})
