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
  const hold = (text: string | null, { key = 'b1', nth = 0 } = {}) => store.holdCursor(chat, id, text === null ? null : { key, text, nth });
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

test('typing not yet saved keeps the block it started in', () => {
  const { write, hold } = setup();
  hold('Ten per seat.');
  hold('Ten per seat, billed yea');
  assert.throws(() => write(DOC.replace('Ten', 'Nine')), HELD);
});

test('text first seen before it was saved is held once it is in the document', () => {
  const { store, chat, id, write, hold } = setup();
  hold('Paid in advance.', { key: 'new' });
  const saved = DOC.replace('Ten per seat.', 'Ten per seat.\n\nPaid in advance.');
  store.save(chat, id, saved);
  assert.throws(() => write(saved.replace('in advance', 'monthly')), HELD);
});

test('the title is held like a block, and the user is never refused', () => {
  const { store, chat, id, write, hold } = setup();
  hold('# Brief', { key: 'title' });
  assert.throws(() => store.rename(chat, id, 'Offer'), HELD);
  assert.throws(() => write(DOC.replace('# Brief', '# Offer')), HELD);
  store.save(chat, id, DOC.replace('# Brief', '# Mine'));
  store.rename(chat, id, 'Theirs', { actor: 'user' });
});
