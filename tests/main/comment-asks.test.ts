import { whatWasDone } from '../../contrib/huddle/server/run-hooks';
import { wrapSqliteDatabase } from '../../src/main/persistence';
import { isHuddleLine } from '../../contrib/huddle/common/lines';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import { CommentAsks } from '../../src/main/comment-asks';
import { officeEngines } from '../../contrib/office/server/engine';
import { askMessage } from '../../src/shared/comment-asks';
import type { Block } from '../../src/shared/transcript';

async function setup() {
  const { db, threads } = openStores();
  const chat = (await threads.create(null, 'm')).id;
  const comments = new CommentStore(wrapSqliteDatabase(db));
  const document = await new ArtifactStore(wrapSqliteDatabase(db)).create(chat, 'Brief', '# Pricing\n\nHigh.\n');
  const blocks: Block[] = [];
  const commentAsks = new CommentAsks({
    comments,
    submission: { canDeliver: () => true, deliver: () => 'sent' as never },
    hooks: { isInternalLine: isHuddleLine, describeWork: whatWasDone },
    personaName: () => 'Pengy',
    blocks: () => blocks
  });
  const asked = (await commentAsks.add(chat, document.id, { quote: 'High.' }, '@Pengy bring in an expert'));
  blocks.push({ id: 1, kind: 'user', text: askMessage({ id: asked.id, quote: 'High.', body: asked.body }) });
  const did = async (name: string, args: Record<string, unknown>, output: string) =>
    blocks.push({ id: blocks.length + 1, kind: 'tool', callId: String(blocks.length), name, args, output, state: 'done', sub: false });
  const replies = async () => (await comments.list(chat)).filter((comment) => comment.parentId === asked.id);

  return { chat, comments, commentAsks, blocks, asked, did, replies };
}

test('an agent that asked experts and said nothing gets one reply written from what it did', async () => {
  const { chat, commentAsks, blocks, did, replies } = await setup();
  did('huddle_remove', { member: 'PR' }, 'PR left the Huddle session.');
  did('huddle_add', { hat: 'finance' }, 'CFO joined the Huddle session.');
  did('huddle_tell', { member: 'CFO' }, 'Sent to CFO.');
  blocks.push({ id: 9, kind: 'user', text: '[Huddle] Legal posted in the Huddle chat:\nDone.' });
  (await commentAsks.turnEnded(chat, 'done'));
  (await commentAsks.turnEnded(chat, 'done'));
  assert.deepEqual(
    (await replies()).map((reply) => reply.body),
    ['PR left the Huddle session. CFO joined the Huddle session. Asked CFO.']
  );
});

test('an agent that replied itself gets no second reply', async () => {
  const { chat, comments, commentAsks, asked, did, replies } = await setup();
  did('huddle_tell', { member: 'CFO' }, 'Sent to CFO.');
  (await comments.reply(chat, asked.id, 'I asked the CFO.', 'persona'));
  (await commentAsks.turnEnded(chat, 'done'));
  assert.equal((await replies()).length, 1);
});

test('what an agent does in a later turn is not reported as its answer', async () => {
  const { chat, commentAsks, did, replies } = await setup();
  (await commentAsks.turnEnded(chat, 'done'));
  did('huddle_tell', { member: 'CFO' }, 'Sent to CFO.');
  (await commentAsks.turnEnded(chat, 'done'));
  assert.equal((await replies()).length, 0);
});

test('a deleted reply leaves the thread and its other replies', async () => {
  const { chat, comments, commentAsks, asked, replies } = await setup();
  const first = (await comments.reply(chat, asked.id, 'First.', 'user'));
  (await comments.reply(chat, asked.id, 'Second.', 'user'));
  (await commentAsks.delete(chat, first.id));
  assert.deepEqual(
    (await replies()).map((reply) => reply.body),
    ['Second.']
  );
  assert.ok((await comments.list(chat)).some((comment) => comment.id === asked.id));
});

test('a reply of the agent that the user deleted is not put back', async () => {
  const { chat, commentAsks, blocks, asked, replies } = await setup();
  blocks.push({ id: 2, kind: 'text', text: 'Lowered it.', streaming: false });
  (await commentAsks.turnEnded(chat, 'done'));
  (await commentAsks.delete(chat, (await replies())[0].id));
  (await commentAsks.turnEnded(chat, 'done'));
  assert.equal((await replies()).length, 0);

  (await commentAsks.reply(chat, asked.id, '@Pengy try again'));
  (await commentAsks.turnEnded(chat, 'done'));
  assert.deepEqual(
    (await replies()).map((reply) => reply.body),
    ['@Pengy try again', 'Lowered it.']
  );
});

test('a request about a pinned comment says where the puck is, and only then', async () => {
  const { line, focus } = officeEngines.pptx.wordsOfAnchor!({ slide: 256, at: { x: 0.5, y: 0.9 } })!;

  assert.match(askMessage({ id: 1, quote: 'Slide 2', body: 'Fix', pinned: line, focus }), /Pinned to empty space/);
  assert.doesNotMatch(askMessage({ id: 1, quote: 'Slide 2', body: 'Fix' }), /Pinned/);
});
