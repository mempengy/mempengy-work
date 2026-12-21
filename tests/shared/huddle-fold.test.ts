import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldHuddles, groupBlocks } from '../../src/renderer/src/groups'
import type { Block } from '../../src/shared/transcript'

const marker = (id: number, at: 'start' | 'end', huddleId = 'h1'): Block => ({ id, kind: 'huddle_marker', at, huddleId })
const post = (id: number): Block => ({ id, kind: 'huddle_post', from: 'member:t1', to: null, body: `post ${id}`, quote: '', depth: 0, commentId: null } as unknown as Block)
const user = (id: number): Block => ({ id, kind: 'user', text: 'hi', at: 0 } as unknown as Block)
const text = (id: number): Block => ({ id, kind: 'text', text: 'summary', streaming: false } as unknown as Block)

test('an ended huddle folds into one item with its messages counted and the markers gone', () => {
  const items = foldHuddles(groupBlocks([user(1), marker(2, 'start'), post(3), post(4), marker(5, 'end'), text(6)]))
  assert.equal(items.length, 3)
  assert.equal(items[1].kind, 'huddle')
  const h = items[1] as Extract<(typeof items)[number], { kind: 'huddle' }>
  assert.equal(h.messages, 2)
  assert.equal(h.items.length, 2, 'the two posts are inside')
  assert.equal(items[2].kind === 'block' && items[2].b.kind, 'text', 'the summary after the end stays outside')
})

test('a huddle still running is not folded', () => {
  const items = foldHuddles(groupBlocks([marker(1, 'start'), post(2)]))
  assert.ok(items.every((i) => i.kind !== 'huddle'))
})

test('a huddle with a user message inside is not folded, so the user can see it', () => {
  const items = foldHuddles(groupBlocks([marker(1, 'start'), user(2), marker(3, 'end')]))
  assert.ok(items.every((i) => i.kind !== 'huddle'))
})
