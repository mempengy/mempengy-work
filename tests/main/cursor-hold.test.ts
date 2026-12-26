// The block the user is typing in is theirs for that moment: an agent's write to it is refused, everything else stays open.
import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence';
import assert from 'node:assert/strict';
import { ArtifactStore } from '../../src/main/artifacts';
import { CURSOR_HOLD_MS } from '../../src/main/cursor-hold';
import { openStores } from '../support/stores';
import { saveText } from './save-text';
import { editText } from './edit-text';

const DOC = '# Brief\n\n## Price\n\nTen per seat.\n\n## Term\n\n- One year\n- One year\n';
const HELD = /user is editing/;

async function setup() {
  const { db, threads } = openStores();
  let now = 1_000;
  const store = new ArtifactStore(wrapSqliteDatabase(db), () => now);
  const chat = (await threads.create(null, 'm', { title: 'Chat' })).id;
  const { id } = (await store.create(chat, 'Brief', DOC));
  /** An agent's edit: each pair is the words and what they become. */
  const write = async (...changes: [string, string][]) =>
    (await editText(
      store,
      chat,
      id,
      changes.map(([oldText, newText]) => ({ oldText, newText }))
    ));
  /** The cursor in the nth block that reads `text`, as the editor reports it: by the block's ID. */
  const hold = async (text: string | null, { nth = 0, key }: { nth?: number; key?: string } = {}) =>
    (await store.holdCursor(chat, id, text === null ? null : { key: key ?? (await store.listBlocks(chat, id)).filter((block) => block.text === text)[nth].id }));
  const wait = (ms: number) => (now += ms);

  return { store, chat, id, write, hold, wait };
}

test('a write to the block being typed in is refused; other blocks are not', async () => {
  const { store, chat, id, write, hold } = await setup();
  hold('Ten per seat.');
  await assert.rejects(() => write(['Ten', 'Nine']), HELD);
  const [, , price] = (await store.listBlocks(chat, id));
  await assert.rejects(() => store.applyBlocks(chat, id, [{ kind: 'delete', id: price.id }]), HELD);
  write(['## Price', '## Cost']);
});

test('the hold ends when the cursor leaves, and after a minute without typing', async () => {
  const { write, hold, wait } = await setup();
  hold('Ten per seat.');
  hold(null);
  write(['Ten', 'Nine']);
  hold('Nine per seat.');
  wait(CURSOR_HOLD_MS);
  write(['Nine', 'Eight']);
});

test('of two equal blocks only the one with the cursor is held', async () => {
  const { store, chat, id, hold } = await setup();
  hold('- One year', { nth: 1 });
  const [first, second] = (await store.listBlocks(chat, id)).filter((block) => block.text === '- One year');
  (await store.applyBlocks(chat, id, [{ kind: 'update', id: first.id, text: '- Two years' }]));
  await assert.rejects(() => store.applyBlocks(chat, id, [{ kind: 'update', id: second.id, text: '- Three years' }]), HELD);
});

test('a block the editor made is held once the user has saved it', async () => {
  const { store, chat, id, write, hold } = await setup();
  hold(null, { key: 'made-by-editor' });
  (await store.holdCursor(chat, id, { key: 'made-by-editor' }));
  write(['Ten', 'Nine']);
  (await store.saveBlocks(chat, id, [{ kind: 'insert', id: 'made-by-editor', after: (await store.listBlocks(chat, id))[2].id, text: 'Paid in advance.' }]));
  (await store.holdCursor(chat, id, { key: 'made-by-editor' }));
  await assert.rejects(() => write(['Paid in advance.', 'Paid later.']), HELD);
});

test('a block edited by the agent through operations keeps the hold on the block, not on its words', async () => {
  const { store, chat, id, hold } = await setup();
  const [, , price] = (await store.listBlocks(chat, id));
  hold('Ten per seat.');
  await assert.rejects(() => store.applyBlocks(chat, id, [{ kind: 'update', id: price.id, text: 'Nine per seat.' }]), HELD);
  (await store.applyBlocks(chat, id, [{ kind: 'insert', after: price.id, text: 'Another block.' }]));
});

test('the title is held like a block, and the user is never refused', async () => {
  const { store, chat, id, write, hold } = await setup();
  hold('# Brief', { key: 'title' });
  await assert.rejects(() => store.rename(chat, id, 'Offer'), HELD);
  await assert.rejects(() => write(['# Brief', '# Offer']), HELD);
  (await saveText(store, chat, id, DOC.replace('# Brief', '# Mine')));
  (await store.rename(chat, id, 'Theirs', { actor: 'user' }));
});
