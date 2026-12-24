import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffTextBlocks } from '../../src/shared/block-write';
import { readEditorBlocks, readStoreBlocks } from '../../src/renderer/src/components/doc-editor/block-sync';

const DOC = '# Plan\n\nAlpha\n\n- one\n- two\n\nOmega\n';
const blocksOf = (ids: string[], texts: string[], tights: boolean[] = []) => ids.map((id, i) => ({ id, text: texts[i], tight: tights[i] ?? false }));
const DOC_BLOCKS = blocksOf(['t', 'a', 'l1', 'l2', 'z'], ['# Plan', 'Alpha', '- one', '- two', 'Omega'], [false, false, true, false, false]);

test('the store blocks of a document with a title: the first is the title, the rest are the body', () => {
  const read = readStoreBlocks(DOC_BLOCKS);
  assert.equal(read.titleId, 't');
  assert.deepEqual(read.bodyIds, ['a', 'l1', 'l2', 'z']);
  assert.deepEqual(
    read.blocks.map((block) => [block.id, block.tight]),
    [
      ['t', false],
      ['a', false],
      ['l1', true],
      ['l2', false],
      ['z', false]
    ]
  );
});

test('a document with no title line has body blocks only', () => {
  const read = readStoreBlocks(blocksOf(['a', 'b'], ['Alpha', 'Beta']));
  assert.equal(read.titleId, null);
  assert.deepEqual(read.bodyIds, ['a', 'b']);
});

test('the editor blocks pair with the text under the editor IDs, the title block keeping its ID', () => {
  const read = readEditorBlocks(DOC, ['a', 'l1', 'l2', 'z'], 't', () => 'made')!;
  assert.deepEqual(
    read.blocks.map((block) => block.id),
    ['t', 'a', 'l1', 'l2', 'z']
  );
  assert.equal(read.titleId, 't');
});

test('a title added by the user gets an ID, and a text that does not pair up with the editor blocks is refused', () => {
  const added = readEditorBlocks(DOC, ['a', 'l1', 'l2', 'z'], null, () => 'made')!;
  assert.equal(added.titleId, 'made');
  assert.equal(
    readEditorBlocks(DOC, ['a', 'l1'], 't', () => 'made'),
    null
  );
});

test('typing, Enter and a removed title become operations on the blocks that changed', () => {
  const stored = readStoreBlocks(DOC_BLOCKS);
  const typed = readEditorBlocks('# Plan\n\nAlpha!\n\n- one\n- two\n\nOmega\n', ['a', 'l1', 'l2', 'z'], 't', () => 'made')!;
  assert.deepEqual(diffTextBlocks(stored.blocks, typed.blocks), [{ kind: 'update', id: 'a', text: 'Alpha!', tight: false }]);
  const entered = readEditorBlocks('# Plan\n\nAlpha\n\nNew\n\n- one\n- two\n\nOmega\n', ['a', 'n', 'l1', 'l2', 'z'], 't', () => 'made')!;
  assert.deepEqual(diffTextBlocks(stored.blocks, entered.blocks), [{ kind: 'insert', id: 'n', after: 'a', text: 'New', tight: false }]);
  const untitled = readEditorBlocks('Alpha\n\n- one\n- two\n\nOmega\n', ['a', 'l1', 'l2', 'z'], 't', () => 'made')!;
  assert.deepEqual(diffTextBlocks(stored.blocks, untitled.blocks), [{ kind: 'delete', id: 't' }]);
});
