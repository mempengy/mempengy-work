import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ToolMessage } from 'langchain'
import { planGuard, planTools, PLAN_REFUSAL, CHANGES_THINGS } from '../../src/main/agent/plan-mode'
import { toolsForMode } from '../../src/main/agent/modes'

const req = (name: string, thread = 'T') => ({ toolCall: { id: 'c1', name, args: {} }, tool: undefined, state: {}, runtime: { configurable: { thread_id: thread } } }) as any

test('while planning, tools that change things are refused and reads pass through', async () => {
  const guard: any = planGuard((id) => id === 'T')
  let ran = 0
  const next = async () => (ran++, new ToolMessage({ content: 'ok', tool_call_id: 'c1' }))
  for (const name of CHANGES_THINGS) {
    const r = await guard.wrapToolCall(req(name), next)
    assert.equal(r.content, PLAN_REFUSAL, name)
    assert.equal(r.status, 'error')
  }
  assert.equal(ran, 0)
  assert.equal((await guard.wrapToolCall(req('read_file'), next)).content, 'ok')
  assert.equal((await guard.wrapToolCall(req('git_diff'), next)).content, 'ok')
})

test('the guard follows the flag live, and leaves other chats alone', async () => {
  let on = true
  const guard: any = planGuard(() => on)
  const next = async () => new ToolMessage({ content: 'ok', tool_call_id: 'c1' })
  assert.equal((await guard.wrapToolCall(req('write_file'), next)).content, PLAN_REFUSAL)
  on = false
  assert.equal((await guard.wrapToolCall(req('write_file'), next)).content, 'ok')
})

test('exit_plan is a code-only tool, and does nothing when plan mode is off', async () => {
  const [exit] = planTools({ isPlanning: () => false, setPlanning: () => assert.fail('must not change') })
  assert.equal(exit.name, 'exit_plan')
  const out = await (exit as any).invoke({ summary: 'x' }, { configurable: { thread_id: 'T' } })
  assert.match(String(out), /not on/)
  assert.ok(toolsForMode('code', [exit]).length === 1)
  assert.ok(toolsForMode('work', [exit]).length === 0)
})
