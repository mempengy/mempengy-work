import assert from 'node:assert';
import { activated, closed, emptyLayout, forgotten, keyOf, layoutOf, opened, pruned, reopened, retitledSideChat, type Tab } from '../src/renderer/src/tabs';

const docTab = (id: number): Tab => ({ kind: 'doc', id });
const sideChats: Tab = { kind: 'sideChats' };
const sideChat = (id: string): Tab => ({ kind: 'sideChat', id });
let layout = emptyLayout();
layout = opened(layout, docTab(1));
layout = opened(layout, docTab(2));
layout = opened(layout, { kind: 'contrib:page', id: 'b1' });
layout = opened(layout, { kind: 'files' }, false);
assert.deepEqual(layout.open.map(keyOf), ['doc:1', 'doc:2', 'contrib:page:b1', 'files']);
assert.equal(layout.active, 'contrib:page:b1', 'opening activates, unless asked not to');
assert.equal(opened(layout, docTab(1)).open.length, 4, 'opening an open tab only focuses it');
assert.equal(opened(layout, docTab(1)).active, 'doc:1');

// closing the active tab hands focus to the right neighbour, else the left
let reclosed = closed(activated(layout, 'doc:2'), 'doc:2');
assert.equal(reclosed.active, 'contrib:page:b1');
reclosed = closed(activated(layout, 'files'), 'files');
assert.equal(reclosed.active, 'contrib:page:b1', 'last tab falls back to the left');
reclosed = closed(layout, 'doc:1');
assert.equal(reclosed.active, 'contrib:page:b1', 'closing a background tab keeps the active one');
assert.equal(closed(layout, 'nope'), layout);
// closing everything leaves an empty, valid layout
let e = layout;
for (const tab of [...layout.open]) {
  e = closed(e, keyOf(tab));
}

assert.deepEqual([e.open.length, e.active], [0, null]);
assert.equal(e.closed.length, 4);

// reopen: most recent first, and a reopened tab leaves the closed list
const restored = reopened(e);
assert.equal(restored.active, 'doc:1'.length ? keyOf(e.closed[0]) : '', 'reopens the last closed');
assert.equal(restored.closed.length, 3);
assert.equal(reopened(emptyLayout()).open.length, 0);
const bothClosed = closed(closed(opened(opened(emptyLayout(), docTab(1)), docTab(2)), 'doc:1'), 'doc:2');
assert.deepEqual(bothClosed.closed.map(keyOf), ['doc:2', 'doc:1']);
assert.equal(keyOf(reopened(bothClosed).open[0]), 'doc:2');
// closed list is capped and has no duplicates
let mixed = emptyLayout();
for (let i = 0; i < 30; i++) {
  mixed = closed(opened(mixed, docTab(i)), `doc:${i}`);
}

assert.equal(mixed.closed.length, 10);
mixed = closed(opened(closed(opened(emptyLayout(), docTab(5)), 'doc:5'), docTab(5)), 'doc:5');
assert.equal(mixed.closed.length, 1);

// documents that no longer exist disappear everywhere
const prunedLayout = pruned(layout, new Set([2]));
assert.deepEqual(prunedLayout.open.map(keyOf), ['doc:2', 'contrib:page:b1', 'files']);
assert.equal(prunedLayout.active, 'contrib:page:b1');
assert.equal(pruned(activated(layout, 'doc:1'), new Set([2])).active, 'doc:2', 'active falls to the first remaining');
assert.equal(pruned(layout, new Set([1, 2])), layout, 'nothing to prune returns the same object');
// several browser tabs are separate tabs, and the key uses the id
let bt = opened(opened(emptyLayout(), { kind: 'contrib:page', id: 'x' }), { kind: 'contrib:page', id: 'y' });
assert.deepEqual(bt.open.map(keyOf), ['contrib:page:x', 'contrib:page:y']);
bt = closed(bt, 'contrib:page:x');
assert.equal(bt.closed[0].kind === 'contrib:page' && bt.closed[0].id, 'x');
assert.equal(keyOf(reopened(bt).open[1]), 'contrib:page:x');
const sideTabs = opened(opened(emptyLayout(), sideChats), sideChat('child-1'), false);
assert.deepEqual(sideTabs.open.map(keyOf), ['sideChats', 'sideChat:child-1'], 'the side-chat list and each child conversation have distinct tabs');
assert.equal(keyOf(closed(sideTabs, 'sideChats').closed[0]), 'sideChats', 'the list tab can be reopened like other pane tabs');
const deletedSideTab = forgotten(closed(sideTabs, 'sideChat:child-1'), 'sideChat:child-1');
assert.ok(
  ![...deletedSideTab.open, ...deletedSideTab.closed].some((tab) => keyOf(tab) === 'sideChat:child-1'),
  'deleting a side chat also forgets its closed tab'
);
const renamedSideTab = retitledSideChat(closed(sideTabs, 'sideChat:child-1'), 'child-1', 'AI-generated title');
assert.equal((renamedSideTab.closed[0] as Extract<Tab, { kind: 'sideChat' }>).title, 'AI-generated title', 'generated titles update saved side-chat tabs');

// Layouts saved before the tag was renamed from `k` to `kind`, and before browser tabs had ids, still load.
const saved = new Map<string, string>();
saved.set(
  'pengy.tabs.old',
  JSON.stringify({ open: [{ k: 'doc', id: 3 }, { k: 'browser' }, { kind: 'files' }, { id: 9 }, null], active: 'browser', closed: [{ k: 'jobs' }] })
);
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key)
  }
});
const old = layoutOf('old');
assert.deepEqual(
  old.open.map(keyOf),
  ['doc:3', 'contrib:browser:legacy', 'files'],
  'old tags are read, untagged entries dropped, an id-less browser tab gets the legacy id'
);
assert.equal(old.active, 'contrib:browser:legacy');
assert.deepEqual(old.closed.map(keyOf), ['jobs']);
console.log('tabs: all checks passed');
