import assert from 'node:assert'
import { activated, closed, emptyLayout, forgotten, keyOf, opened, pruned, reopened, retitledSideChat, type Tab } from '../src/renderer/src/tabs'

const d = (id: number): Tab => ({ k: 'doc', id })
const sideChats: Tab = { k: 'sideChats' }
const sideChat = (id: string): Tab => ({ k: 'sideChat', id })
let l = emptyLayout()
l = opened(l, d(1)); l = opened(l, d(2)); l = opened(l, { k: 'browser', id: 'b1' }); l = opened(l, { k: 'files' }, false)
assert.deepEqual(l.open.map(keyOf), ['doc:1', 'doc:2', 'browser:b1', 'files']); assert.equal(l.active, 'browser:b1', 'opening activates, unless asked not to')
assert.equal(opened(l, d(1)).open.length, 4, 'opening an open tab only focuses it'); assert.equal(opened(l, d(1)).active, 'doc:1')

// closing the active tab hands focus to the right neighbour, else the left
let c = closed(activated(l, 'doc:2'), 'doc:2'); assert.equal(c.active, 'browser:b1')
c = closed(activated(l, 'files'), 'files'); assert.equal(c.active, 'browser:b1', 'last tab falls back to the left')
c = closed(l, 'doc:1'); assert.equal(c.active, 'browser:b1', 'closing a background tab keeps the active one')
assert.equal(closed(l, 'nope'), l)
// closing everything leaves an empty, valid layout
let e = l; for (const t of [...l.open]) e = closed(e, keyOf(t)); assert.deepEqual([e.open.length, e.active], [0, null]); assert.equal(e.closed.length, 4)

// reopen: most recent first, and a reopened tab leaves the closed list
let r = reopened(e); assert.equal(r.active, 'doc:1'.length ? keyOf(e.closed[0]) : '', 'reopens the last closed'); assert.equal(r.closed.length, 3)
assert.equal(reopened(emptyLayout()).open.length, 0)
let k = closed(closed(opened(opened(emptyLayout(), d(1)), d(2)), 'doc:1'), 'doc:2'); assert.deepEqual(k.closed.map(keyOf), ['doc:2', 'doc:1'])
assert.equal(keyOf(reopened(k).open[0]), 'doc:2')
// closed list is capped and has no duplicates
let m = emptyLayout(); for (let i = 0; i < 30; i++) m = closed(opened(m, d(i)), `doc:${i}`); assert.equal(m.closed.length, 10)
m = closed(opened(closed(opened(emptyLayout(), d(5)), 'doc:5'), d(5)), 'doc:5'); assert.equal(m.closed.length, 1)

// documents that no longer exist disappear everywhere
const p = pruned(l, new Set([2])); assert.deepEqual(p.open.map(keyOf), ['doc:2', 'browser:b1', 'files']); assert.equal(p.active, 'browser:b1')
assert.equal(pruned(activated(l, 'doc:1'), new Set([2])).active, 'doc:2', 'active falls to the first remaining')
assert.equal(pruned(l, new Set([1, 2])), l, 'nothing to prune returns the same object')
// several browser tabs are separate tabs, and the key uses the id
let bt = opened(opened(emptyLayout(), { k: 'browser', id: 'x' }), { k: 'browser', id: 'y' }); assert.deepEqual(bt.open.map(keyOf), ['browser:x', 'browser:y'])
bt = closed(bt, 'browser:x'); assert.equal(bt.closed[0].k === 'browser' && bt.closed[0].id, 'x'); assert.equal(keyOf(reopened(bt).open[1]), 'browser:x')
const sideTabs = opened(opened(emptyLayout(), sideChats), sideChat('child-1'), false)
assert.deepEqual(sideTabs.open.map(keyOf), ['sideChats', 'sideChat:child-1'], 'the side-chat list and each child conversation have distinct tabs')
assert.equal(keyOf(closed(sideTabs, 'sideChats').closed[0]), 'sideChats', 'the list tab can be reopened like other pane tabs')
const deletedSideTab = forgotten(closed(sideTabs, 'sideChat:child-1'), 'sideChat:child-1')
assert.ok(![...deletedSideTab.open, ...deletedSideTab.closed].some((t) => keyOf(t) === 'sideChat:child-1'), 'deleting a side chat also forgets its closed tab')
const renamedSideTab = retitledSideChat(closed(sideTabs, 'sideChat:child-1'), 'child-1', 'AI-generated title')
assert.equal((renamedSideTab.closed[0] as Extract<Tab, { k: 'sideChat' }>).title, 'AI-generated title', 'generated titles update saved side-chat tabs')
console.log('tabs: all checks passed')
