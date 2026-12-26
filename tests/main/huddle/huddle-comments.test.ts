import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../../src/main/persistence';
import assert from 'node:assert/strict';
import { openStores } from '../../support/stores';
import { HuddleService } from '../../../contrib/huddle/server/service';
import { CommentStore } from '../../../src/main/comments';
import { ArtifactStore } from '../../../src/main/artifacts';
import { PRESET_HATS } from '../../../contrib/huddle/common/hats';
import { newHuddleStore } from '../../support/huddle-db';

/** A chat with a document, a critic and a legal member, and a service wired to the real comment store. */
async function setup() {
  const { db, threads } = openStores();
  const parent = (await threads.create(null, 'm', { title: 'Chat' }));
  const artifacts = new ArtifactStore(wrapSqliteDatabase(db));
  const doc = (await artifacts.create(parent.id, 'Brief', '# Pricing\n\nThe price is high.\n'));
  const comments = new CommentStore(wrapSqliteDatabase(db));
  const huddles = newHuddleStore(db);
  const started: [string, string][] = [];
  const service = new HuddleService({
    huddles,
    threads,
    artifacts,
    comments,
    runs: { start: (threadId, text) => void started.push([threadId, text]), stop: () => undefined, isBusy: () => false },
    usage: () => 0,
    personaName: () => 'Pengy'
  });
  const hat = (id: string) => PRESET_HATS.find((preset) => preset.id === id)!.id;
  const memberOf = (name: string) => huddles.memberByName(huddles.active(parent.id)!.id, name)!.threadId;

  return { parent, doc, comments, huddles, service, hat, memberOf, started };
}

test('a member asks about a passage: the question is a comment, and its answer is a reply on that comment', async () => {
  const { parent, doc, comments, service, hat, memberOf } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  const asked = (await service.ask(critic, 'Legal', 'Is the price binding?', { artifactId: doc.id, quote: 'The price is high.' }));
  const thread = (await comments.list(parent.id, doc.id));
  assert.equal(thread.length, 1);
  assert.equal(thread[0].author, `agent:${critic}`);
  assert.match(thread[0].body, /^@Legal Is the price binding\?/);
  // Legal answers in the thread: the answer is also a reply on the comment, by Legal.
  (await service.reply(legal, asked.id, 'Yes, it binds.'));
  await new Promise((resolve) => setImmediate(resolve));
  const replies = (await comments.list(parent.id, doc.id)).filter((comment) => comment.parentId === thread[0].id);
  assert.deepEqual(
    replies.map((reply) => [reply.author, reply.body]),
    [[`agent:${legal}`, 'Yes, it binds.']]
  );
});

test('a user comment that mentions a member reaches it in the huddle, and the answer is asked for on that comment', async () => {
  const { parent, doc, comments, service, hat, memberOf, started } = await setup();
  (await service.start(parent.id, 'Review', [hat('legal')]));
  const legal = memberOf('Legal');
  const comment = (await comments.add(parent.id, doc.id, { quote: 'The price is high.', body: 'Check the contract terms', author: 'user' }));
  started.length = 0;
  (await service.mentionInComment(parent.id, 'Legal', { commentId: comment.id, others: [] }));
  assert.ok(
    started.some(
      ([startedId, text]) =>
        startedId === legal &&
        text.includes(`[Huddle] The user mentioned you in comment thread #${comment.id} on "The price is high.": Check the contract terms`) &&
        text.includes(`artifact_comment_reply tool with id ${comment.id}`)
    )
  );
});
