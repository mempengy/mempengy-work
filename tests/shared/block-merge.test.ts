import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffBlocks, splitBlocks } from '../../src/shared/block-merge';

test('blocks are paragraphs, headings, fences and top-level list items', () => {
  const md = '# Title\ntext\n\n- a\n  - nested\n- b\n\n```js\nx\n\ny\n```\n\n| a |\n| --- |\n| 1 |\n';
  assert.deepEqual(
    splitBlocks(md).map((block) => block.text),
    ['# Title', 'text', '- a\n  - nested', '- b', '```js\nx\n\ny\n```', '| a |\n| --- |\n| 1 |']
  );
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
