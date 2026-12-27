import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHIP } from '../../src/shared/doc-chips';
import {
  applyMarkdown,
  blocksIn as readBlocks,
  blocksOut as writeBlocks,
  LINK_BLOCK,
  markEmptyHeadings,
  type DocBlock
} from '../../src/renderer/src/components/doc-editor/markdown';

/** Every block converted here has inline text, and children where they are read. */
type TextBlock = Omit<DocBlock, 'content' | 'children'> & { content: { type: string; text: string }[]; children: TextBlock[] };
const blocksIn = (blocks: DocBlock[]) => readBlocks(blocks) as TextBlock[];
const blocksOut = (blocks: DocBlock[]) => writeBlocks(blocks) as TextBlock[];

const text = (content: string) => [{ type: 'text', text: content, styles: {} }];
const paragraph = (content: string, id?: string) => ({ ...(id ? { id } : {}), type: 'paragraph', props: {}, content: text(content), children: [] });

test('diagrams and links to other artifacts become blocks, and go back as they were', () => {
  const diagram = { type: 'codeBlock', props: { language: 'mermaid' }, content: text('graph TD'), children: [] };
  const plain = [diagram, paragraph('[[flow:3|Sign up]]'), paragraph('[[a2ui:4|Board]]'), paragraph('[[html:5|Mock]]')];
  const shown = blocksIn(plain);
  assert.deepEqual(
    shown.map((block) => block.type),
    ['mermaid', 'artifactLink', 'artifactLink', 'artifactLink']
  );
  assert.deepEqual(shown[1].props, { kind: 'flow', artifactId: '3', title: 'Sign up' });
  assert.deepEqual(
    blocksOut(shown).map((block) => [block.type, block.content[0].text]),
    plain.map((block) => [block.type, block.content[0].text])
  );
});

test('a link inside a sentence is a chip, and ordinary text and code are left alone', () => {
  const [sentence, code] = [
    paragraph('See [[doc:7|Plan]] first'),
    { type: 'codeBlock', props: { language: 'js' }, content: text('[[doc:7|Plan]]'), children: [] }
  ];
  const [sentenceBlock, codeBlock] = blocksIn([sentence, code]);
  assert.deepEqual(
    sentenceBlock.content.map((node: { type: string }) => node.type),
    ['text', 'artifactChip', 'text']
  );
  assert.deepEqual(codeBlock.content, code.content);
  assert.equal(
    blocksOut([sentenceBlock])[0]
      .content.map((node: { text: string }) => node.text)
      .join(''),
    'See [[doc:7|Plan]] first'
  );
});

test('nested blocks are converted too', () => {
  const [list] = blocksIn([{ type: 'bulletListItem', props: {}, content: text('x'), children: [paragraph('[[flow:3|F]]')] }]);
  assert.equal(list.children[0].type, 'artifactLink');
  assert.equal(blocksOut([list])[0].children[0].content[0].text, '[[flow:3|F]]');
});

/** An editor whose Markdown is one paragraph per line. */
function fakeEditor(lines: string[]) {
  let nextId = 0;
  const fresh = (list: object[]) => list.map((block) => ({ ...block, id: `new${++nextId}` }));
  let blocks = lines.map((line, i) => paragraph(line, `b${i}`)) as { id: string; content: { text: string }[] }[];
  const editor = {
    get document() {
      return [...blocks];
    },
    tryParseMarkdownToBlocks: (md: string) => md.split('\n').map((line) => paragraph(line)),
    replaceBlocks(old: { id: string }[], next: object[]) {
      const insertedBlocks = fresh(next) as typeof editor.document;
      const at = editor.document.findIndex((block) => block.id === old[0].id);
      blocks.splice(at, old.length, ...insertedBlocks);

      return { insertedBlocks };
    },
    insertBlocks(next: object[], ref: { id: string }, where: 'before' | 'after') {
      const added = fresh(next) as typeof editor.document;
      blocks.splice(editor.document.findIndex((block) => block.id === ref.id) + (where === 'after' ? 1 : 0), 0, ...added);

      return added;
    },
    removeBlocks: (old: { id: string }[]) => void (blocks = blocks.filter((block) => !old.some((oldBlock) => oldBlock.id === block.id)))
  };

  return editor;
}

const linesOf = (e: ReturnType<typeof fakeEditor>) => e.document.map((block) => block.content[0].text);

test('new Markdown replaces only the blocks that changed', async () => {
  const editor = fakeEditor(['one', 'two', 'three', 'four']);
  const changed = await applyMarkdown(editor, 'zero\none\ntwo and more\nfour', async () => false);
  assert.deepEqual(linesOf(editor), ['zero', 'one', 'two and more', 'four']);
  assert.deepEqual(
    editor.document.filter((block) => block.id.startsWith('b')).map((block) => block.id),
    ['b0', 'b3']
  );
  assert.deepEqual(
    changed!.map((change) => change.from),
    [0, 3],
    'text that only grew is not shown as new from its start'
  );
});

test('nothing is touched when the document moved on meanwhile, or when only an empty line is extra', async () => {
  const stale = fakeEditor(['one']);
  assert.equal(await applyMarkdown(stale, 'two', async () => true), null);
  assert.deepEqual(linesOf(stale), ['one']);
  const typing = fakeEditor(['one', '']);
  assert.deepEqual(await applyMarkdown(typing, 'one', async () => false), []);
  assert.deepEqual(linesOf(typing), ['one', '']);
});

test('an empty heading is read as a heading, and code and a typed # are left alone', () => {
  const marked = markEmptyHeadings('# \n\nBody\n\n\\#\n\n```sh\n#\n```\n');
  assert.equal(marked, '# pengy-empty-heading\n\nBody\n\n\\#\n\n```sh\n#\n```\n');

  const [heading] = blocksIn([{ type: 'heading', props: { level: 1 }, content: text('pengy-empty-heading'), children: [] }]);
  assert.equal(heading.type, 'heading');
  assert.deepEqual(heading.content, []);
});

test('the inline chip and the block link card have different names', () => {
  assert.notEqual(CHIP, LINK_BLOCK);
});
