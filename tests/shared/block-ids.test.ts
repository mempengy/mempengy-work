import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchBlocks } from '../../src/shared/block-ids';
import { splitBlocks } from '../../src/shared/block-merge';

const DOC = '# Brief\n\nIntro text here.\n\n## Pricing\n\nWe charge ten dollars a seat.\n\n- first item\n- second item\n';

/** The blocks of `before` numbered from 1, followed into `after`: each new block's text with the ID it kept, or null. */
const follow = (before: string, after: string) => {
  const old = splitBlocks(before).map((block, i) => ({ id: i + 1, text: block.text }));

  return matchBlocks(
    old,
    splitBlocks(after).map((block) => block.text)
  );
};

const ids = (before: string, after: string) => follow(before, after);

test('unchanged and reformatted blocks keep their IDs', () => {
  assert.deepEqual(ids(DOC, DOC), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(ids(DOC, DOC.replace(/^- /gm, '* ')), [1, 2, 3, 4, 5, 6]);
});

test('an edited block and a renamed heading keep their IDs', () => {
  assert.deepEqual(ids(DOC, DOC.replace('ten dollars', 'twelve dollars')), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(ids(DOC, DOC.replace('## Pricing', '## Costs')), [1, 2, 3, 4, 5, 6]);
});

test('new blocks get none, and removed blocks take theirs with them', () => {
  assert.deepEqual(ids(DOC, DOC.replace('Intro text here.', 'Intro text here.\n\nMore.')), [1, 2, null, 3, 4, 5, 6]);
  assert.deepEqual(ids(DOC, DOC.replace('## Pricing\n\n', '')), [1, 2, 4, 5, 6]);
  assert.deepEqual(ids(DOC, DOC.replace('We charge ten dollars a seat.', 'Ask sales.\n\nNothing is listed.')), [1, 2, 3, null, null, 5, 6]);
});

test('a heading renamed with a block added under it keeps its ID', () => {
  assert.deepEqual(ids(DOC, DOC.replace('## Pricing', '## Costs\n\nAll of them.')), [1, 2, 3, null, 4, 5, 6]);
});

test('a block edited while another is added beside it keeps its ID', () => {
  const after = DOC.replace('We charge ten dollars a seat.', 'Note.\n\nWe charge ten dollars for a seat.');
  assert.deepEqual(ids(DOC, after), [1, 2, 3, null, 4, 5, 6]);
});

test('a moved block keeps its ID', () => {
  const after = `${DOC.replace('Intro text here.\n\n', '')}\nIntro text here.\n`;
  assert.deepEqual(ids(DOC, after), [1, 3, 4, 5, 6, 2]);
});
