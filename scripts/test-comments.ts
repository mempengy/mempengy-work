import type { StructuredToolInterface } from '@langchain/core/tools';
import assert from 'node:assert';
import { openStores } from '../tests/support/stores';
import { ArtifactStore } from '../src/main/artifacts';
import { CommentStore } from '../src/main/comments';
import { artifactTools } from '../src/main/agent/tools/artifact-tools';

const { db, threads: th } = openStores();
const first = th.create('/w', 'm', { title: 'a' }),
  second = th.create('/w', 'm', { title: 'b' });
const comments = new CommentStore(db);
const arts = new ArtifactStore(db);
const docA = arts.create(first.id, 'Doc A', 'x'),
  docA2 = arts.create(first.id, 'Doc A2', 'y');
const t1 = comments.add(first.id, docA.id, { quote: '  the price  ', body: 'Is this right?', author: 'user' });
assert.equal(t1.quote, 'the price');
assert.equal(t1.parentId, null);
assert.equal(t1.author, 'user');
assert.throws(() => comments.add(first.id, docA.id, { quote: 'q', body: '   ', author: 'user' }), /some text/);
const reply = comments.reply(first.id, t1.id, 'Fixed it.', 'persona');
assert.equal(reply.parentId, t1.id);
assert.throws(() => comments.reply(first.id, reply.id, 'nested', 'user'), /no comment thread/, 'replies cannot be replied to');
assert.throws(() => comments.reply(second.id, t1.id, 'x', 'user'), /no comment thread/, 'other task cannot reach it');
assert.equal(comments.list(second.id).length, 0);
const other = comments.add(first.id, docA2.id, { quote: 'qq', body: 'on doc 2', author: 'user' });
assert.equal(comments.list(first.id, docA.id).length, 2);
assert.equal(comments.list(first.id, docA2.id).length, 1);
assert.equal(comments.reply(first.id, other.id, 'r', 'user').docId, docA2.id, 'replies stay on the document');
comments.delete(first.id, other.id);
assert.ok(
  comments.describeOpen(first.id, new Map([[docA.id, 'Doc A']])).includes(`#${t1.id} [artifact #${docA.id} "Doc A"] on "the price"`) &&
    comments.describeOpen(first.id).includes('agent: Fixed it.')
);
comments.resolve(first.id, t1.id, true);
assert.equal(comments.describeOpen(first.id), 'There are no open comments.');
assert.throws(() => comments.resolve(second.id, t1.id, true), /no comment thread/);
comments.resolve(first.id, t1.id, false);
comments.delete(first.id, t1.id);
assert.equal(comments.list(first.id).length, 0, 'deleting the thread removes replies');
const t2 = comments.add(first.id, docA.id, { quote: 'x', body: 'y', author: 'user' });
const tools: Record<string, StructuredToolInterface> = Object.fromEntries(artifactTools(arts, comments).map((tool) => [tool.name, tool]));
const cfg = { configurable: { thread_id: first.id } };
const listed = await tools.artifact_comments.invoke({}, cfg);
assert.ok(listed.includes(`#${t2.id}`));
await tools.artifact_comment_reply.invoke({ id: t2.id, text: 'done' }, cfg);
// The thread is the user's: the agent answers it and leaves it for them to resolve.
assert.match(await tools.artifact_comment_resolve.invoke({ id: t2.id }, cfg), /only they resolve it/);
await tools.artifact_comment_add.invoke({ artifact_id: docA.id, quote: 'z', text: 'check this' }, cfg);
assert.equal(comments.list(first.id).filter((comment) => comment.author !== 'user').length, 2);
assert.match(await tools.artifact_comment_add.invoke({ quote: 'z', text: 'no id' }, cfg), /pass artifact_id/);
th.delete(first.id);
assert.equal(comments.list(first.id).length, 0, 'task delete cascades');
console.log('comments: all checks passed');
