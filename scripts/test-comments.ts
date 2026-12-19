import assert from 'node:assert'
import { ThreadStore } from '../src/main/db'
import { ArtifactStore } from '../src/main/artifacts'
import { CommentStore } from '../src/main/comments'
import { artifactTools } from '../src/main/agent/artifact-tools'

const th = new ThreadStore(':memory:')
const a = th.create('/w', 'm', 'a'), b = th.create('/w', 'm', 'b')
const c = new CommentStore(th.db)
const t1 = c.add(a.id, '  the price  ', 'Is this right?', 'user')
assert.equal(t1.quote, 'the price'); assert.equal(t1.parentId, null); assert.equal(t1.author, 'user')
assert.throws(() => c.add(a.id, 'q', '   ', 'user'), /some text/)
const r = c.reply(a.id, t1.id, 'Fixed it.', 'agent'); assert.equal(r.parentId, t1.id)
assert.throws(() => c.reply(a.id, r.id, 'nested', 'user'), /no comment thread/, 'replies cannot be replied to')
assert.throws(() => c.reply(b.id, t1.id, 'x', 'user'), /no comment thread/, 'other task cannot reach it')
assert.equal(c.list(b.id).length, 0)
assert.ok(c.describeOpen(a.id).includes(`#${t1.id} on "the price"`) && c.describeOpen(a.id).includes('agent: Fixed it.'))
c.resolve(a.id, t1.id, true); assert.equal(c.describeOpen(a.id), 'There are no open comments.')
assert.throws(() => c.resolve(b.id, t1.id, true), /no comment thread/)
c.resolve(a.id, t1.id, false); c.delete(a.id, t1.id); assert.equal(c.list(a.id).length, 0, 'deleting the thread removes replies')
const t2 = c.add(a.id, 'x', 'y', 'user')
const tools: any = Object.fromEntries(artifactTools(new ArtifactStore(th.db), c).map((x: any) => [x.name, x]))
const cfg = { configurable: { thread_id: a.id } }
assert.ok((await tools.artifact_comments.invoke({}, cfg)).includes(`#${t2.id}`))
await tools.artifact_comment_reply.invoke({ id: t2.id, text: 'done' }, cfg)
await tools.artifact_comment_resolve.invoke({ id: t2.id }, cfg)
await tools.artifact_comment_add.invoke({ quote: 'z', text: 'check this' }, cfg)
assert.equal(c.list(a.id).filter((x) => x.author === 'agent').length, 2)
th.delete(a.id); assert.equal(c.list(a.id).length, 0, 'task delete cascades')
console.log('comments: all checks passed')
