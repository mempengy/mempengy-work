import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keyOf, type Tab } from '../../src/renderer/src/tabs'

test('a tab with an id is one per kind and id; one without is one per kind', () => {
  const tabs: Tab[] = [{ kind: 'doc', id: 3 }, { kind: 'expertLog', id: 't1' }, { kind: 'sideChat', id: 't1' }, { kind: 'files' }, { kind: 'facilitatorLog' }, { kind: 'experts' }]
  assert.deepEqual(tabs.map(keyOf), ['doc:3', 'expertLog:t1', 'sideChat:t1', 'files', 'facilitatorLog', 'experts'])
  assert.equal(new Set(tabs.map(keyOf)).size, tabs.length)
})
