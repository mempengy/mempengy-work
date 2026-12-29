import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { ArtifactStore } from '@mempengy/core/artifacts';
import { DatabaseComments } from '@mempengy/core/data/database/comments';
import { AnchorFollower, anchorFor } from '@mempengy/core/anchor-follow';
import { registerFileEngine } from '@mempengy/core/file-engine';
import { officeEngines } from '@mempengy/features/office/server/engine';
import { buildDeck } from '@mempengy/shared/features/office/common/engine/pptx';
import { editDeck } from '@mempengy/shared/features/office/common/engine/office-edit';
import { withDocument } from '@mempengy/shared/features/office/common/engine/office-document';

for (const [format, engine] of Object.entries(officeEngines)) {
  registerFileEngine(format, engine);
}

const edit = (bytes: Uint8Array, edits: unknown[]) =>
  withDocument(bytes, 'pptx', async (doc) => {
    editDeck(doc, edits, (path) => path);

    return doc.export();
  });

async function setup() {
  const { appDb, threads } = openStores();
  const chat = (await threads.create(null, 'm')).id;
  const comments = new DatabaseComments(appDb);
  const files = new ArtifactStore(appDb);
  const bytes = await buildDeck({
    slides: [
      { layout: 'bullets', title: 'First', bullets: ['alpha point'] },
      { layout: 'bullets', title: 'Second', bullets: ['beta point'] }
    ]
  });
  const deck = await files.createFile(chat, 'Deck', { format: 'pptx', bytes, markdown: '' });
  let moves = 0;
  const follower = new AnchorFollower(comments, () => moves++);
  const write = async (before: Uint8Array, edits: unknown[]) => {
    const after = await edit(before, edits);
    follower.follow({ threadId: chat, docId: deck.id, format: 'pptx', before, after });

    return { after, lost: await follower.settled(chat, deck.id) };
  };

  const onlyComment = async () => (await comments.list(chat, deck.id))[0];

  return { chat, comments, files, deck, bytes, follower, write, onlyComment, countMoves: () => moves };
}

test('a pinned comment follows its slide when the slides are reordered and when it is deleted', async () => {
  const { chat, comments, files, deck, bytes, write, onlyComment, countMoves } = await setup();
  const placed = await anchorFor(files, chat, deck.id, { slide: 2, at: { x: 0.15, y: 0.4 } });
  const pin = placed?.anchor;
  await comments.add(chat, deck.id, { quote: 'Slide 2', body: 'Check this', author: 'user', pin });

  const moved = await write(bytes, [{ op: 'move_slide', slide: 2, index: 1 }]);
  assert.equal((await onlyComment()).quote, 'Slide 1');
  assert.equal(countMoves(), 1);

  const deleted = await write(moved.after, [{ op: 'delete_slide', slide: 1 }]);
  assert.equal((await onlyComment()).pin?.lost, 'slide');
  assert.equal(deleted.lost.length, 1);
});

test('a comment made before pins is pinned to its slide at the next write', async () => {
  const { chat, comments, deck, bytes, write, onlyComment } = await setup();
  await comments.add(chat, deck.id, { quote: 'Slide 2', body: 'Older comment', author: 'user' });

  await write(bytes, [{ op: 'move_slide', slide: 2, index: 1 }]);

  assert.equal((await onlyComment()).quote, 'Slide 1');
  assert.equal((await onlyComment()).pin?.at, undefined);
});
