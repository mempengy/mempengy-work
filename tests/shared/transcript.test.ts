// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyEvent, applyUser, emptyState, fromItems, shouldShowInitialThinking, type TState } from '../../src/shared/transcript'
import type { AgentEvent } from '../../src/shared/events'
import type { ThreadItem } from '../../src/shared/ipc'

const fold = (evs: AgentEvent[], s: TState = emptyState(), at = 0) => evs.reduce((acc, e) => applyEvent(acc, e, at), s)
const thought = (text: string): AgentEvent => ({ type: 'thought', ns: [], text })

test('the same events fold to the same state, whatever the wall clock says', () => {
  const evs: AgentEvent[] = [{ type: 'run_start', threadId: 't' }, thought('hmm'), { type: 'token', ns: [], text: 'hi' }, { type: 'run_end', threadId: 't', reason: 'done' }]
  const a = evs.reduce((s, e, i) => applyEvent(s, e, 1000 + i * 10), emptyState())
  const b = evs.reduce((s, e, i) => applyEvent(s, e, 1000 + i * 10), emptyState())
  assert.deepEqual(a, b)
})

test('a thought lasts from its first event to the one that closes it, not until "now"', () => {
  let s = applyEvent(emptyState(), thought('a'), 1000)
  s = applyEvent(s, { type: 'token', ns: [], text: 'answer' }, 3500)
  const t = s.blocks.find((b) => b.kind === 'thought')
  assert.ok(t?.kind === 'thought')
  assert.equal(t.startedAt, 1000)
  assert.equal(t.ms, 2500)
})

test('replaying persisted items gives the same thought duration after a reload', () => {
  const items: ThreadItem[] = [
    { kind: 'user', text: 'q', at: 900 },
    { kind: 'event', event: thought('a'), at: 1000 },
    { kind: 'event', event: { type: 'token', ns: [], text: 'x' }, at: 4000 },
    { kind: 'event', event: { type: 'run_end', threadId: 't', reason: 'done' }, at: 4100 }
  ]
  const t = fromItems(items).blocks.find((b) => b.kind === 'thought')
  assert.ok(t?.kind === 'thought')
  assert.equal(t.ms, 3000)
})

test('a snapshot taken mid-run plus the later events equals folding everything', () => {
  const evs: AgentEvent[] = [
    { type: 'run_start', threadId: 't' },
    thought('plan'),
    { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } },
    { type: 'tool_end', ns: [], id: 'a', name: 'ls', output: 'x' },
    { type: 'token', ns: [], text: 'done' }
  ]
  const wire = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) // what survives IPC
  const whole = wire(fold(evs, applyUser(emptyState(), 'q', undefined, 0)))
  for (let cut = 0; cut <= evs.length; cut++) {
    const snapshot = wire(fold(evs.slice(0, cut), applyUser(emptyState(), 'q', undefined, 0)))
    assert.deepEqual(wire(fold(evs.slice(cut), snapshot)), whole, `cut at ${cut}`)
  }
})

test('a run that never ended (app quit mid-run) reads as stopped, not running', () => {
  const s = fromItems([
    { kind: 'user', text: 'q', at: 1 },
    { kind: 'event', event: { type: 'run_start', threadId: 't' }, at: 2 },
    { kind: 'event', event: { type: 'tool_start', ns: [], call: { id: 'a', name: 'ls', args: {} } }, at: 3 }
  ])
  assert.equal(s.status, 'stopped')
  assert.equal(s.blocks.find((b) => b.kind === 'tool')?.kind === 'tool' && (s.blocks.find((b) => b.kind === 'tool') as any).state, 'error')
})

test('shouldShowInitialThinking shows after finished text or artifact_create, but hides during streaming text or active group', () => {
  const start = applyUser(emptyState(), 'q', undefined, 100)
  assert.equal(shouldShowInitialThinking(start), true)

  const streaming = applyEvent(start, { type: 'token', ns: [], text: 'Working...' }, 200)
  assert.equal(shouldShowInitialThinking(streaming), false)

  const finishedText: TState = {
    ...streaming,
    blocks: streaming.blocks.map((b) => (b.kind === 'text' ? { ...b, streaming: false } : b))
  }
  assert.equal(shouldShowInitialThinking(finishedText), true)

  const withGroup = fold(
    [
      thought('hmm'),
      { type: 'tool_start', ns: [], call: { id: 't1', name: 'read_file', args: {} } },
      { type: 'tool_end', ns: [], id: 't1', name: 'read_file', output: 'ok' }
    ],
    finishedText
  )
  assert.equal(shouldShowInitialThinking(withGroup), false)

  const afterArtifactCreate = fold(
    [
      { type: 'tool_start', ns: [], call: { id: 'a1', name: 'artifact_create', args: {} } },
      { type: 'tool_end', ns: [], id: 'a1', name: 'artifact_create', output: 'ok' }
    ],
    finishedText
  )
  assert.equal(shouldShowInitialThinking(afterArtifactCreate), true)

  const loneStreamingThought = applyEvent(finishedText, thought('hmm'), 300)
  assert.equal(shouldShowInitialThinking(loneStreamingThought), false)
  const loneFinishedThought: TState = {
    ...loneStreamingThought,
    blocks: loneStreamingThought.blocks.map((b) => (b.kind === 'thought' ? { ...b, streaming: false, ms: 500 } : b))
  }
  assert.equal(shouldShowInitialThinking(loneFinishedThought), false)

  const loneFinishedTool = fold(
    [
      { type: 'tool_start', ns: [], call: { id: 'r1', name: 'read_file', args: {} } },
      { type: 'tool_end', ns: [], id: 'r1', name: 'read_file', output: 'ok' }
    ],
    finishedText
  )
  assert.equal(shouldShowInitialThinking(loneFinishedTool), false)
})
