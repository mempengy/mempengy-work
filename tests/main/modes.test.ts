import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toolsForMode } from '../../src/main/agent/modes'
import { codingPrompt, systemPrompt } from '../../src/main/agent/prompts'

const names = ['bash', 'bash_start', 'web_search', 'read_document', 'ask_user', 'memory_save', 'browser_navigate', 'artifact_create', 'artifact_edit', 'flow_create', 'a2ui_show', 'html_update', 'write_docx', 'write_xlsx']
const tools = names.map((name) => ({ name }))
const sb = { enabled: true, network: false }

test('a work chat keeps every tool', () => {
  assert.deepEqual(toolsForMode('work', tools).map((t) => t.name), names)
})

test('a code chat drops artifact and Office tools and keeps the rest', () => {
  assert.deepEqual(toolsForMode('code', tools).map((t) => t.name), ['bash', 'bash_start', 'web_search', 'read_document', 'ask_user', 'memory_save', 'browser_navigate'])
})

test('the coding prompt is about code and never mentions artifacts', () => {
  const p = codingPrompt(sb, 'Project note.')
  assert.match(p, /coding agent/)
  assert.match(p, /Project note\./)
  assert.doesNotMatch(p, /artifact|a2ui|write_docx/)
  assert.match(systemPrompt(sb, ''), /artifact_create/)
})
