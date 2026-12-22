import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffBlocks, mergeMarkdown, splitBlocks } from '../../src/shared/block-merge';

const doc = (...blocks: string[]) => `${blocks.join('\n\n')}\n`;

test('blocks are paragraphs, headings, fences and top-level list items', () => {
  const md = '# Title\ntext\n\n- a\n  - nested\n- b\n\n```js\nx\n\ny\n```\n\n| a |\n| --- |\n| 1 |\n';
  assert.deepEqual(
    splitBlocks(md).map((block) => block.text),
    ['# Title', 'text', '- a\n  - nested', '- b', '```js\nx\n\ny\n```', '| a |\n| --- |\n| 1 |']
  );
});

test('text typed while the agent wrote another block is kept, along with the write', () => {
  const base = doc('# T', 'one', 'two');
  assert.equal(mergeMarkdown(base, doc('# T', 'one typed', 'two'), doc('# T', 'one', 'two by agent')), doc('# T', 'one typed', 'two by agent'));
});

test('a save made from text older than the agent write does not undo it', () => {
  const base = doc('# T', 'one');
  assert.equal(mergeMarkdown(base, doc('# T', 'one', 'mine'), doc('# T', 'one rewritten', 'agent added')), doc('# T', 'one rewritten', 'agent added', 'mine'));
});

test('a section draft shown in the editor is not saved over the pending marker', () => {
  const stored = doc('# T', 'intro', '## A', '[[pending: a]]');
  const shown = doc('# T', 'intro', '## A', 'half a sent', 'and more');
  assert.equal(mergeMarkdown(shown, doc('# T', 'intro typed', '## A', 'half a sent', 'and more'), stored), doc('# T', 'intro typed', '## A', '[[pending: a]]'));
});

test('the same block changed by both keeps the user text, and only that block', () => {
  const base = doc('one', 'two', 'three');
  assert.equal(mergeMarkdown(base, doc('one', 'two mine', 'three'), doc('one agent', 'two agent', 'three agent')), doc('one agent', 'two mine', 'three agent'));
});

test('blocks the user did not touch keep the spelling in the store', () => {
  const stored = '# T\n\n- a_b\n- two\n\nkeep __this__\n\nedit me\n';
  const base = '# T\n\n* a\\_b\n\n* two\n\nkeep **this**\n\nedit me\n';
  const mine = base.replace('edit me', 'edited');
  assert.equal(mergeMarkdown(base, mine, stored), '# T\n\n- a_b\n- two\n\nkeep __this__\n\nedited\n');
});

test('a block the editor cannot show survives a save', () => {
  const base = doc('one', 'two');
  assert.equal(mergeMarkdown(base, doc('one!', 'two'), doc('one', '<!-- note -->', 'two')), doc('one!', '<!-- note -->', 'two'));
});

test('deletions on either side apply', () => {
  const base = doc('a', 'b', 'c', 'd');
  assert.equal(mergeMarkdown(base, doc('a', 'c', 'd'), doc('a', 'b', 'c')), doc('a', 'c'));
});

test('a block the agent split differently is never duplicated', () => {
  const out = mergeMarkdown(doc('x', 'head', 'body'), doc('x', 'head', 'body typed'), doc('x', '**head** body'));
  assert.equal(out, doc('x', 'head', 'body typed'));
});

test('two writers taking turns on one document both keep their blocks', () => {
  let store = doc('# T', 'a', 'b');
  let editor = store;
  let synced = store;
  const save = () => {
    store = mergeMarkdown(synced, editor, store);
    synced = editor;
  };

  editor = editor.replace('a', 'a1');
  store = store.replace('b', 'b1');
  save();
  store = store.replace('b1', 'b2');
  editor = editor.replace('a1', 'a2');
  save();
  assert.equal(store, doc('# T', 'a2', 'b2'));
});

test('an item the user edited takes the bullet the list already uses', () => {
  assert.equal(mergeMarkdown('* a\n\n* b\n', '* a\n\n* b typed\n', '- a\n- b\n'), '- a\n- b typed\n');
});

test('diffBlocks reports separate changes separately', () => {
  assert.deepEqual(
    diffBlocks([1, 2, 3, 4, 5], [1, 9, 3, 4, 8, 7], (left, right) => left === right),
    [
      { from: 1, to: 2, insert: [9] },
      { from: 4, to: 5, insert: [8, 7] }
    ]
  );
});
