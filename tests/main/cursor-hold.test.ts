// The block the user is typing in is theirs for that moment: an agent's write to it is refused, everything else stays open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ArtifactStore } from '../../src/main/artifacts';
import { CURSOR_HOLD_MS } from '../../src/main/cursor-hold';
import { openStores } from '../support/stores';

const DOC = '# Brief\n\n## Price\n\nTen per seat.\n\n## Term\n\n- One year\n- One year\n';
const HELD = /user is editing/;

function setup() {
  const { db, threads } = openStores();
  let now = 1_000;
  const store = new ArtifactStore(db, () => now);
  const chat = threads.create(null, 'm', { title: 'Chat' }).id;
  const { id } = store.create(chat, 'Brief', DOC);
  const write = (markdown: string) => store.write(chat, id, { markdown });
  /** The cursor in the nth block that reads `text`, as the editor reports it: by the block's ID. */
  const hold = (text: string | null, { nth = 0, key }: { nth?: number; key?: string } = {}) =>
    store.holdCursor(chat, id, text === null ? null : { key: key ?? store.listBlocks(chat, id).filter((block) => block.text === text)[nth].id });
  const wait = (ms: number) => (now += ms);

  return { store, chat, id, write, hold, wait };
}

test('a write to the block being typed in is refused; other blocks are not', () => {
  const { write, hold } = setup();
  hold('Ten per seat.');
  assert.throws(() => write(DOC.replace('Ten', 'Nine')), HELD);
  assert.throws(() => write(DOC.replace('Ten per seat.\n\n', '')), HELD);
  write(DOC.replace('## Price', '## Cost').replace('- One year\n- One', '- Two years\n- One'));
});

test('the hold ends when the cursor leaves, and after a minute without typing', () => {
  const { write, hold, wait } = setup();
  hold('Ten per seat.');
  hold(null);
  write(DOC.replace('Ten', 'Nine'));
  hold('Nine per seat.');
  wait(CURSOR_HOLD_MS);
  write(DOC.replace('Ten', 'Eight'));
});

test('of two equal blocks only the one with the cursor is held', () => {
  const { write, hold } = setup();
  hold('- One year', { nth: 1 });
  write(DOC.replace('- One year\n- One year', '- Two years\n- One year'));
  assert.throws(() => write(DOC.replace('- One year\n- One year', '- Two years\n- Three years')), HELD);
});

test('a block the editor made is held once the user has saved it', () => {
  const { store, chat, id, write, hold } = setup();
  hold(null, { key: 'made-by-editor' });
  store.holdCursor(chat, id, { key: 'made-by-editor' });
  write(DOC.replace('Ten', 'Nine'));
  store.saveBlocks(chat, id, [{ kind: 'insert', id: 'made-by-editor', after: store.listBlocks(chat, id)[2].id, text: 'Paid in advance.' }]);
  store.holdCursor(chat, id, { key: 'made-by-editor' });
  assert.throws(() => write(DOC.replace('Ten', 'Eight').replace('Nine', 'Eight')), HELD);
});

test('a block edited by the agent through operations keeps the hold on the block, not on its words', () => {
  const { store, chat, id, hold } = setup();
  const [, , price] = store.listBlocks(chat, id);
  hold('Ten per seat.');
  assert.throws(() => store.applyBlocks(chat, id, [{ kind: 'update', id: price.id, text: 'Nine per seat.' }]), HELD);
  store.applyBlocks(chat, id, [{ kind: 'insert', after: price.id, text: 'Another block.' }]);
});

test('the title is held like a block, and the user is never refused', () => {
  const { store, chat, id, write, hold } = setup();
  hold('# Brief', { key: 'title' });
  assert.throws(() => store.rename(chat, id, 'Offer'), HELD);
  assert.throws(() => write(DOC.replace('# Brief', '# Offer')), HELD);
  store.save(chat, id, DOC.replace('# Brief', '# Mine'));
  store.rename(chat, id, 'Theirs', { actor: 'user' });
});
