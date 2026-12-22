import { test } from 'node:test'
import assert from 'node:assert/strict'
import { huddleNoteText, isHuddleEcho, isHuddleLine } from '../../../src/shared/huddle/lines'

test('lines the huddle sends to the facilitator are not the user\'s messages', () => {
  assert.ok(isHuddleEcho('[Huddle] Critic posted:\nthe churn figure is thin'))
  assert.ok(isHuddleEcho('[Huddle] CFO asks you in thread 4 about "12%":\nwhy?'))
  assert.ok(isHuddleEcho('[Huddle] CFO replied in thread 4:\nbecause'))
  assert.ok(!isHuddleEcho('[Huddle] Thread 4 between A and B is full. Last two messages:\nx'), 'a full thread is worth a note')
  assert.ok(isHuddleEcho('[Huddle] The huddle has ended. Write the summary for the user with three headings. Do not call any tools.'), 'instructions to the facilitator are not shown')
  assert.ok(isHuddleEcho('[Huddle] Resumed. Continue where you stopped.'))
  assert.ok(isHuddleLine('[Huddle] Wrapping up. Finish.') && !isHuddleLine('Huddle with me'))
  assert.equal(huddleNoteText('[Huddle] Wrapping up.\nmore'), 'Wrapping up.')
})

test('the moderator trace holds its whole conversation between the huddle markers, without the band\'s own lines', async () => {
  const { moderatorBlocks } = await import('../../../src/shared/huddle/lines')
  const b = (kind: string, extra = {}) => ({ id: 1, kind, ...extra }) as never
  const blocks = [b('thought'), b('huddle_marker', { at: 'start' }), b('thought'), b('tool'), b('text'), b('huddle_post'), b('huddle_marker', { at: 'end' }), b('tool')]
  assert.deepEqual(moderatorBlocks(blocks).map((x: { kind: string }) => x.kind), ['thought', 'tool', 'text'])
})
