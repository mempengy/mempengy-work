// A reply split into pieces reads the same as the whole of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { splitMarkdown } from '../../src/renderer/src/lib/markdown-pieces';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkStringify);

/** The top-level blocks of the text, written back out, which drops positions and shows any difference in content. */
const blocksOf = (text: string) => {
  const tree = parser.parse(text);

  return tree.children.map((child) => parser.stringify({ type: 'root', children: [child] }));
};

const SAMPLES = {
  paragraphs: 'One.\n\nTwo **bold**.\n\nThree.',
  headings: '# Title\n\nText.\n\n## Part\n\n- a\n- b\n\nAfter.',
  looseList: '1. First\n\n2. Second\n\n   More of second.\n\n3. Third\n\nDone.',
  fenceWithBlankLines: 'Code:\n\n```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\nAfter the code.',
  tildeFence: '~~~\nx\n\ny\n~~~\n\nEnd.',
  unclosedFence: 'Start\n\n```js\nlet x = 1;\n\nlet y',
  indentedCode: 'Para\n\n    code line\n\n    more code\n\nPara two.',
  table: '| a | b |\n|---|---|\n| 1 | 2 |\n\nBelow the table.',
  quotes: '> one\n> two\n\n> three\n\nText.',
  nestedList: '- a\n\n  - nested\n\n- b\n\nEnd',
  thematicBreak: 'Above\n\n---\n\nBelow',
  trailingBlank: 'Hello\n\n',
  empty: ''
};

for (const [name, text] of Object.entries(SAMPLES)) {
  test(`pieces read as the whole: ${name}`, () => {
    const pieces = splitMarkdown(text);
    assert.deepEqual(pieces.flatMap(blocksOf), blocksOf(text));
  });
}

test('paragraphs and headings become pieces of their own', () => {
  assert.equal(splitMarkdown(SAMPLES.paragraphs).length, 3);
});

test('a blank line inside a code fence does not end the piece', () => {
  const pieces = splitMarkdown(SAMPLES.fenceWithBlankLines);
  assert.equal(pieces.length, 3);
  assert.match(pieces[1], /const b = 2;\n```$/);
});

test('text with a link definition stays whole', () => {
  const text = 'See [the docs][d].\n\nMore.\n\n[d]: https://example.com';
  assert.deepEqual(splitMarkdown(text), [text]);
});
