import assert from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { ThreadStore } from '../src/main/db'
import { ArtifactStore } from '../src/main/artifacts'
import { CommentStore } from '../src/main/comments'
import { artifactTools } from '../src/main/agent/artifact-tools'
import { flowLinkMarker, parseFlow, parseFlowLink } from '../src/shared/flow'
import { docLinkMarker, parseDocLink } from '../src/shared/doc-link'

const threads = new ThreadStore(':memory:')
const t = threads.create('/w', 'm', 'x')
const t2 = threads.create('/w', 'm', 'y')
const s = new ArtifactStore(threads.db)
assert.equal(s.get(t.id), null)
assert.throws(() => s.edit(t.id, undefined, 'a', 'b'), /no artifact yet/)

// create / replace-by-title / new title
const a = s.create(t.id, 'Brief', '# Brief\n\nHello world.\nHello again.\n')
assert.equal(s.list(t.id).length, 1); assert.equal(a.version, 1)
const a2 = s.create(t.id, 'brief', '# Brief\n\nrewritten\n'); assert.equal(a2.id, a.id, 'same title (any case) replaces'); assert.equal(a2.version, 2)
const b = s.create(t.id, 'Plan', 'steps'); assert.notEqual(b.id, a.id); assert.equal(s.list(t.id).length, 2)
assert.equal(s.get(t.id)!.id, b.id, 'default is the most recently touched')
assert.equal(s.get(t.id, a.id)!.title, 'Brief')

// isolation between tasks
assert.equal(s.get(t2.id, a.id), null); assert.throws(() => s.edit(t2.id, a.id, 'x', 'y'), /no artifact #/)
assert.equal(s.versions(t2.id, a.id).length, 0); assert.equal(s.list(t2.id).length, 0)
s.save(t2.id, a.id, 'hijack'); assert.ok(s.get(t.id, a.id)!.markdown.includes('rewritten'), 'other task cannot save')

// edit rules, versions
s.write(t.id, a.id, 'Brief', '# Brief\n\nHello world.\nHello again.\n')
s.edit(t.id, a.id, 'world', 'there')
assert.throws(() => s.edit(t.id, a.id, 'Hello', 'Bye'), /2 places/)
assert.throws(() => s.edit(t.id, a.id, 'nope', 'x'), /not found/)
assert.ok(s.get(t.id, a.id)!.markdown.includes('Hello there.'))
assert.equal(s.versions(t.id, b.id).length, 0, 'versions are per document')
s.save(t.id, a.id, '# Renamed\n\nbody'); assert.equal(s.get(t.id, a.id)!.title, 'Renamed')
const n = s.versions(t.id, a.id).length
s.save(t.id, a.id, '# Renamed\n\nbody more'); assert.equal(s.versions(t.id, a.id).length, n, 'further typing adds none')
const oldest = s.versions(t.id, a.id).at(-1)!
const r = s.restore(t.id, a.id, oldest.id)!; assert.ok(r.version > 1)
assert.equal(s.restore(t.id, a.id, 99999)!.id, a.id)
for (let i = 0; i < 60; i++) s.write(t.id, b.id, undefined, 'v' + i)
assert.equal(s.versions(t.id, b.id).length, 50)

// tools
const cs = new CommentStore(threads.db)
const tools: any = Object.fromEntries(artifactTools(s, cs).map((x: any) => [x.name, x]))
const cfg = { configurable: { thread_id: t2.id } }
const createdDocMessage = await tools.artifact_create.invoke({ title: 'One', markdown: '# One\nbody' }, cfg)
assert.match(createdDocMessage, /Created artifact #\d+ "One"/)
assert.match(createdDocMessage, /\[\[doc:\d+\|One\]\]/)
assert.match(await tools.artifact_create.invoke({ title: 'Two', markdown: 'x' }, cfg), /Created/)
assert.match(await tools.artifact_create.invoke({ title: 'two', markdown: 'y' }, cfg), /Replaced/)
assert.equal((await tools.artifact_list.invoke({}, cfg)).split('\n').length, 2)
const one = s.list(t2.id).find((d) => d.title === 'One')!
assert.ok((await tools.artifact_read.invoke({ artifact_id: one.id }, cfg)).includes('body'))
assert.match(await tools.artifact_edit.invoke({ artifact_id: one.id, old_text: 'body', new_text: 'done' }, cfg), /updated/)
assert.match(await tools.artifact_edit.invoke({ artifact_id: a.id, old_text: 'x', new_text: 'y' }, cfg), /^Error: There is no artifact #/, 'a failing tool returns its error to the model')
assert.match(await tools.artifact_edit.invoke({ old_text: 'x', new_text: 'y' }, cfg), /pass artifact_id/, 'several artifacts need an id')
assert.match(await tools.artifact_read.invoke({}, cfg), /pass artifact_id/)
assert.match(await tools.artifact_edit.invoke({ artifact_id: one.id, old_text: 'zzz', new_text: 'y' }, cfg), /^Error: old_text was not found/)

// Side-chat tools resolve to the parent's artifacts and comments without copying them.
const side = threads.clone(t.id, undefined, 'Side chat', false)
threads.markSideChat(side.id, { type: 'doc', label: 'Brief', quote: 'Hello' })
const sideTools: any = Object.fromEntries(artifactTools(s, cs, (id) => threads.resourceThreadId(id)).map((x: any) => [x.name, x]))
const sideCfg = { configurable: { thread_id: side.id } }
assert.equal(threads.resourceThreadId(side.id), t.id)
assert.match(await sideTools.artifact_list.invoke({}, sideCfg), new RegExp(`#${a.id} \\[doc\\]`))
assert.ok((await sideTools.artifact_read.invoke({ artifact_id: a.id }, sideCfg)).includes('Brief'))
assert.match(await sideTools.artifact_create.invoke({ title: 'From side chat', markdown: '# From side chat\n\nShared.' }, sideCfg), /Created artifact/)
assert.ok(s.list(t.id).some((d) => d.title === 'From side chat'))
assert.equal(s.list(side.id).length, 0, 'side chat creates into the parent artifact collection')
assert.match(await sideTools.artifact_comment_add.invoke({ artifact_id: a.id, quote: 'Hello', text: 'Side-chat comment' }, sideCfg), /Added comment/)
assert.equal(cs.list(t.id, a.id).length, 1, 'side-chat comments are attached to the shared parent artifact')
assert.equal(cs.list(side.id).length, 0)

// migration from the one-document-per-task layout
const old = new DatabaseSync(':memory:')
old.exec(`PRAGMA foreign_keys = ON;
  CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, workspace TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
  INSERT INTO threads VALUES ('T','t','/w','m',1,1);
  CREATE TABLE artifacts (thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, title TEXT NOT NULL, markdown TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL, user_edited INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE artifact_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE, version INTEGER NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE comments (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE, parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE, quote TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, author TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
  INSERT INTO artifacts VALUES ('T','Old doc','# Old doc\n\ntext',3,5,1);
  INSERT INTO artifact_versions (thread_id, version, title, markdown, at) VALUES ('T',1,'Old doc','first',2),('T',2,'Old doc','second',3);
  INSERT INTO comments (thread_id, quote, body, author, created_at) VALUES ('T','text','why?','user',4);`)
const ms = new ArtifactStore(old as any); const mc = new CommentStore(old as any)
const doc = ms.get('T')!; assert.equal(doc.title, 'Old doc'); assert.equal(doc.version, 3)
assert.equal(ms.versions('T', doc.id).length, 2, 'versions carried over')
assert.equal(mc.list('T', doc.id).length, 1, 'comments attached to the migrated document')
assert.equal(ms.create('T', 'New', 'n').id !== doc.id, true)
new ArtifactStore(old as any); new CommentStore(old as any) // reopening is a no-op
assert.equal(ms.list('T').length, 2)
old.exec("DELETE FROM threads WHERE id='T'"); assert.equal(ms.list('T').length, 0, 'cascade still works after migration')
threads.delete(t.id); assert.equal(s.list(t.id).length, 0)

// flow artifacts: create, update preserving positions, validation, and link syntax
const t3 = threads.create('/w', 'm', 'flows')
const cfg3 = { configurable: { thread_id: t3.id } }
const fMsg = await tools.flow_create.invoke({
  title: 'Auth Flow',
  direction: 'LR',
  nodes: [{ id: 'a', label: 'Start', type: 'input' }, { id: 'b', label: 'Verify', type: 'default' }],
  edges: [{ source: 'a', target: 'b', label: 'token' }]
}, cfg3)
assert.match(fMsg, /Created flow artifact #\d+ "Auth Flow"/)
assert.match(fMsg, /\[\[flow:\d+\|Auth Flow\]\]/)
const fRow = s.list(t3.id).find((d) => d.kind === 'flow')!
assert.equal(fRow.kind, 'flow')
assert.equal(fRow.pending, 0)
assert.deepEqual(parseFlowLink(flowLinkMarker(fRow.id, fRow.title)), { id: fRow.id, title: 'Auth Flow' })
assert.deepEqual(parseFlowLink(`\\[[flow:${fRow.id}\\|Auth Flow\\]]`), { id: fRow.id, title: 'Auth Flow' })
assert.deepEqual(parseDocLink(docLinkMarker(one.id, one.title)), { id: one.id, title: 'One' })
assert.deepEqual(parseDocLink(`\\[[doc:${one.id}\\|One\\]]`), { id: one.id, title: 'One' })
const moved = parseFlow(s.get(t3.id, fRow.id)!.markdown)
moved.nodes[0].x = 123
moved.nodes[0].y = 45
s.save(t3.id, fRow.id, JSON.stringify(moved))
await tools.flow_update.invoke({
  artifact_id: fRow.id,
  nodes: [{ id: 'a', label: 'Start Here', type: 'input' }, { id: 'b', label: 'Verify' }, { id: 'c', label: 'Done', type: 'output' }],
  edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }]
}, cfg3)
const updated = parseFlow(s.get(t3.id, fRow.id)!.markdown)
assert.equal(updated.nodes.find((n) => n.id === 'a')!.x, 123, 'matching node keeps x')
assert.equal(updated.nodes.find((n) => n.id === 'a')!.y, 45, 'matching node keeps y')
assert.equal(updated.nodes.find((n) => n.id === 'a')!.label, 'Start Here')
assert.equal(updated.nodes.find((n) => n.id === 'c')!.x, undefined, 'new node gets auto-laid out')
assert.match(await tools.flow_create.invoke({
  title: 'Bad',
  nodes: [{ id: 'a', label: 'A' }],
  edges: [{ source: 'a', target: 'missing' }]
}, cfg3), /^Error: Edge at index 0 references unknown target node "missing"/)
// Same title with different kind creates a separate artifact instead of overwriting
const sameTitleDoc = s.create(t3.id, 'Auth Flow', '# Auth Flow\n\ndoc body', 'doc')
assert.notEqual(sameTitleDoc.id, fRow.id, 'doc with same title does not overwrite flow')
assert.equal(sameTitleDoc.kind, 'doc')
assert.equal(s.get(t3.id, fRow.id)!.kind, 'flow', 'existing flow stays untouched')
assert.equal(s.list(t3.id).length, 2)
// Same title and same kind replaces
const replacedFlow = s.create(t3.id, 'auth flow', s.get(t3.id, fRow.id)!.markdown, 'flow')
assert.equal(replacedFlow.id, fRow.id, 'same title + same kind replaces')
assert.equal(s.list(t3.id).length, 2)
threads.delete(t3.id)

console.log('artifacts: all checks passed')
