import assert from 'node:assert';
import { ThreadStore } from '../src/main/db';
import { ArtifactStore } from '../src/main/artifacts';
import { CommentStore } from '../src/main/comments';
import { artifactTools } from '../src/main/agent/tools/artifact-tools';

const th = new ThreadStore(':memory:');
const a = th.create('/w', 'm', 'a'),
  b = th.create('/w', 'm', 'b');
const c = new CommentStore(th.db);
const arts = new ArtifactStore(th.db);
const docA = arts.create(a.id, 'Doc A', 'x'),
  docA2 = arts.create(a.id, 'Doc A2', 'y');
const t1 = c.add(a.id, docA.id, '  the price  ', 'Is this right?', 'user');
assert.equal(t1.quote, 'the price');
assert.equal(t1.parentId, null);
assert.equal(t1.author, 'user');
assert.throws(() => c.add(a.id, docA.id, 'q', '   ', 'user'), /some text/);
const r = c.reply(a.id, t1.id, 'Fixed it.', 'persona');
assert.equal(r.parentId, t1.id);
assert.throws(() => c.reply(a.id, r.id, 'nested', 'user'), /no comment thread/, 'replies cannot be replied to');
assert.throws(() => c.reply(b.id, t1.id, 'x', 'user'), /no comment thread/, 'other task cannot reach it');
assert.equal(c.list(b.id).length, 0);
const other = c.add(a.id, docA2.id, 'qq', 'on doc 2', 'user');
assert.equal(c.list(a.id, docA.id).length, 2);
assert.equal(c.list(a.id, docA2.id).length, 1);
assert.equal(c.reply(a.id, other.id, 'r', 'user').docId, docA2.id, 'replies stay on the document');
c.delete(a.id, other.id);
assert.ok(
  c.describeOpen(a.id, new Map([[docA.id, 'Doc A']])).includes(`#${t1.id} [artifact #${docA.id} "Doc A"] on "the price"`) &&
    c.describeOpen(a.id).includes('agent: Fixed it.')
);
c.resolve(a.id, t1.id, true);
assert.equal(c.describeOpen(a.id), 'There are no open comments.');
assert.throws(() => c.resolve(b.id, t1.id, true), /no comment thread/);
c.resolve(a.id, t1.id, false);
c.delete(a.id, t1.id);
assert.equal(c.list(a.id).length, 0, 'deleting the thread removes replies');
const t2 = c.add(a.id, docA.id, 'x', 'y', 'user');
const tools: any = Object.fromEntries(artifactTools(arts, c).map((x: any) => [x.name, x]));
const cfg = { configurable: { thread_id: a.id } };
assert.ok((await tools.artifact_comments.invoke({}, cfg)).includes(`#${t2.id}`));
await tools.artifact_comment_reply.invoke({ id: t2.id, text: 'done' }, cfg);
await tools.artifact_comment_resolve.invoke({ id: t2.id }, cfg);
await tools.artifact_comment_add.invoke({ artifact_id: docA.id, quote: 'z', text: 'check this' }, cfg);
assert.equal(c.list(a.id).filter((x) => x.author !== 'user').length, 2);
assert.match(await tools.artifact_comment_add.invoke({ quote: 'z', text: 'no id' }, cfg), /pass artifact_id/);
th.delete(a.id);
assert.equal(c.list(a.id).length, 0, 'task delete cascades');
console.log('comments: all checks passed');
