import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ToolMessage } from '@langchain/core/messages'
import { loopGuard, REFUSE_AT, WARN_AT } from '../../src/main/agent/loop-guard'

type Handler = (request: unknown) => Promise<unknown>
const guard = loopGuard() as unknown as { wrapToolCall: (request: unknown, handler: Handler) => Promise<ToolMessage> }

/** Drives the guard the way the agent does: each call gets the next result from `results`. */
function drive(thread = 't') {
  let ran = 0
  return {
    get ran() {
      return ran
    },
    call: (name: string, args: object, result: string, status: 'success' | 'error' = 'success') =>
      guard.wrapToolCall({ toolCall: { name, args, id: `id${ran}` }, runtime: { configurable: { thread_id: thread } } }, async () => {
        ran++
        return new ToolMessage({ content: result, tool_call_id: `id${ran}`, name, status })
      })
  }
}
const text = (m: ToolMessage) => String(m.content)

test('the same call with the same result: a note on the third, a refusal after the fifth', async () => {
  const d = drive('a')
  for (let i = 1; i < WARN_AT; i++) assert.equal(text(await d.call('bash', { command: 'npm test' }, 'FAIL x')), 'FAIL x')
  assert.match(text(await d.call('bash', { command: 'npm test' }, 'FAIL x')), /exact call 3 times/)
  for (let i = WARN_AT + 1; i <= REFUSE_AT; i++) assert.equal(text(await d.call('bash', { command: 'npm test' }, 'FAIL x')), 'FAIL x')
  const refused = await d.call('bash', { command: 'npm test' }, 'FAIL x')
  assert.match(text(refused), /^Refused: bash was called 5 times/)
  assert.equal(refused.status, 'error')
  assert.equal(d.ran, REFUSE_AT, 'the refused call did not run')
})

test('a different result starts the count again', async () => {
  const d = drive('b')
  await d.call('bash', { command: 'npm test' }, 'FAIL 3')
  await d.call('bash', { command: 'npm test' }, 'FAIL 3')
  await d.call('bash', { command: 'npm test' }, 'FAIL 2')
  assert.equal(text(await d.call('bash', { command: 'npm test' }, 'FAIL 2')), 'FAIL 2')
})

test('a successful edit clears the count, so a retry after a fix is not held against the model', async () => {
  const d = drive('c')
  for (let i = 0; i < REFUSE_AT; i++) await d.call('bash', { command: 'npm test' }, 'FAIL')
  await d.call('edit_file', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }, 'Successfully replaced 1 instance')
  assert.equal(text(await d.call('bash', { command: 'npm test' }, 'FAIL')), 'FAIL')
})

test('a failed edit does not clear it', async () => {
  const d = drive('d')
  for (let i = 0; i < REFUSE_AT; i++) await d.call('bash', { command: 'npm test' }, 'FAIL')
  await d.call('edit_file', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }, 'Error: String not found', 'error')
  assert.match(text(await d.call('bash', { command: 'npm test' }, 'FAIL')), /^Refused/)
})

test('argument order does not matter, other arguments are other calls, other chats are separate', async () => {
  const d = drive('e')
  for (let i = 0; i < REFUSE_AT; i++) await d.call('search', { pattern: 'x', glob: '*.ts' }, 'none')
  assert.match(text(await d.call('search', { glob: '*.ts', pattern: 'x' }, 'none')), /^Refused/)
  assert.equal(text(await d.call('search', { pattern: 'y', glob: '*.ts' }, 'none')), 'none')
  assert.equal(text(await drive('other').call('search', { pattern: 'x', glob: '*.ts' }, 'none')), 'none')
})

test('polling and plan updates may repeat', async () => {
  const d = drive('f')
  for (let i = 0; i < REFUSE_AT + 3; i++) assert.equal(text(await d.call('bash_output', { job_id: 1 }, 'running')), 'running')
})
