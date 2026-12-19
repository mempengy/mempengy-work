import assert from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { ThreadStore } from '../src/main/db'
import { ArtifactStore } from '../src/main/artifacts'
import { CommentStore } from '../src/main/comments'
import { artifactTools } from '../src/main/agent/artifact-tools'

const threads = new ThreadStore(':memory:')
const t = threads.create('/w', 'm', 'x')
const s = new ArtifactStore(threads.db)
assert.equal(s.get(t.id), null)
assert.throws(() => s.edit(t.id, 'a', 'b'), /no artifact/)
s.write(t.id, 'Brief', '# Brief\n\nHello world.\nHello again.\n')
assert.equal(s.get(t.id)!.version, 1)
s.edit(t.id, 'world', 'there'); assert.equal(s.get(t.id)!.version, 2)
assert.throws(() => s.edit(t.id, 'Hello', 'Bye'), /2 places/)
assert.throws(() => s.edit(t.id, 'nope', 'x'), /not found/)
assert.ok(s.get(t.id)!.markdown.includes('Hello there.'))
s.save(t.id, '# Renamed\n\nbody'); assert.equal(s.get(t.id)!.title, 'Renamed', 'title follows the first heading')
s.save(t.id, 'user typed'); assert.equal(s.get(t.id)!.title, 'Renamed', 'no heading keeps the title')
 assert.equal(s.get(t.id)!.version, 2); assert.equal(s.versions(t.id).length, 2, 'first user edit after an agent write snapshots it')
s.save(t.id, 'user typed more'); assert.equal(s.versions(t.id).length, 2, 'further typing adds none')
const v1 = s.versions(t.id).at(-1)!
assert.ok(s.versions(t.id)[0].version === 2)
const r = s.restore(t.id, v1.id)!
assert.ok(r.markdown.includes('Hello world.') && r.version === 3); assert.equal(s.versions(t.id)[0].version, 2, 'restore is undoable')
assert.equal(s.restore(t.id, 9999)!.version, 3)
for (let i = 0; i < 60; i++) s.write(t.id, undefined, 'v' + i)
assert.equal(s.versions(t.id).length, 50)
// tools read the thread id from the run config
const tools = artifactTools(s, new CommentStore(threads.db)); const byName = Object.fromEntries(tools.map((x: any) => [x.name, x]))
const cfg = { configurable: { thread_id: t.id } }
console.log(await byName.artifact_create.invoke({ title: 'T', markdown: '# T\nbody' }, cfg))
assert.ok((await byName.artifact_read.invoke({}, cfg)).includes('body'))
console.log(await byName.artifact_edit.invoke({ old_text: 'body', new_text: 'done' }, cfg))
threads.delete(t.id); assert.equal(s.get(t.id), null, 'deleting the thread removes the artifact')
console.log('artifacts: all checks passed')
