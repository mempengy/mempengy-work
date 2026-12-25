import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../../support/stores';
import { HuddleStore } from '../../../contrib/huddle/server/store';
import { HuddleService } from '../../../contrib/huddle/server/service';
import { CommentStore } from '../../../src/main/comments';
import { ArtifactStore } from '../../../src/main/artifacts';
import { PRESET_HATS } from '../../../contrib/huddle/common/hats';

/** A chat with a document, a critic and a legal member, and a service wired to the real comment store. */
function setup() {
  const { db, threads } = openStores();
  const parent = threads.create(null, 'm', { title: 'Chat' });
  const artifacts = new ArtifactStore(db);
  const doc = artifacts.create(parent.id, 'Brief', '# Pricing\n\nThe price is high.\n');
  const comments = new CommentStore(db);
  const huddles = new HuddleStore(db);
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

test('a member asks about a passage: the question is a comment, and its answer is a reply on that comment', () => {
  const { parent, doc, comments, service, hat, memberOf } = setup();
  service.start(parent.id, 'Review', [hat('critic'), hat('legal')]);
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  const asked = service.ask(critic, 'Legal', 'Is the price binding?', { artifactId: doc.id, quote: 'The price is high.' });
  const thread = comments.list(parent.id, doc.id);
  assert.equal(thread.length, 1);
  assert.equal(thread[0].author, `agent:${critic}`);
  assert.match(thread[0].body, /^@Legal Is the price binding\?/);
  // Legal answers in the thread: the answer is also a reply on the comment, by Legal.
  service.reply(legal, asked.id, 'Yes, it binds.');
  const replies = comments.list(parent.id, doc.id).filter((comment) => comment.parentId === thread[0].id);
  assert.deepEqual(
    replies.map((reply) => [reply.author, reply.body]),
    [[`agent:${legal}`, 'Yes, it binds.']]
  );
});

test('a user comment that mentions a member reaches it in the huddle, and the answer is asked for on that comment', () => {
  const { parent, doc, comments, service, hat, memberOf, started } = setup();
  service.start(parent.id, 'Review', [hat('legal')]);
  const legal = memberOf('Legal');
  const comment = comments.add(parent.id, doc.id, { quote: 'The price is high.', body: 'Check the contract terms', author: 'user' });
  started.length = 0;
  service.mentionInComment(parent.id, 'Legal', { commentId: comment.id, others: [] });
  assert.ok(
    started.some(
      ([startedId, text]) =>
        startedId === legal &&
        text.includes(`[Huddle] The user mentioned you in comment thread #${comment.id} on "The price is high.": Check the contract terms`) &&
        text.includes(`artifact_comment_reply tool with id ${comment.id}`)
    )
  );
});
