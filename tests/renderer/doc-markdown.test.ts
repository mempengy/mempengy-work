import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyMarkdown, blocksIn, blocksOut } from '../../src/renderer/src/components/doc-editor/markdown';

const text = (t: string) => [{ type: 'text', text: t, styles: {} }];
const paragraph = (t: string, id?: string) => ({ ...(id ? { id } : {}), type: 'paragraph', props: {}, content: text(t), children: [] });

test('diagrams and links to other artifacts become blocks, and go back as they were', () => {
  const diagram = { type: 'codeBlock', props: { language: 'mermaid' }, content: text('graph TD'), children: [] };
  const plain = [diagram, paragraph('[[flow:3|Sign up]]'), paragraph('[[a2ui:4|Board]]'), paragraph('[[html:5|Mock]]')];
  const shown = blocksIn(plain);
  assert.deepEqual(
    shown.map((b) => b.type),
    ['mermaid', 'flowLink', 'a2uiLink', 'htmlLink']
  );
  assert.deepEqual(shown[1].props, { flowId: '3', title: 'Sign up' });
  assert.deepEqual(
    blocksOut(shown).map((b) => [b.type, b.content[0].text]),
    plain.map((b) => [b.type, b.content[0].text])
  );
});

test('a link inside a sentence is a chip, and ordinary text and code are left alone', () => {
  const [sentence, code] = [
    paragraph('See [[doc:7|Plan]] first'),
    { type: 'codeBlock', props: { language: 'js' }, content: text('[[doc:7|Plan]]'), children: [] }
  ];
  const [a, b] = blocksIn([sentence, code]);
  assert.deepEqual(
    a.content.map((c: { type: string }) => c.type),
    ['text', 'artifactLink', 'text']
  );
  assert.deepEqual(b.content, code.content);
  assert.equal(
    blocksOut([a])[0]
      .content.map((c: { text: string }) => c.text)
      .join(''),
    'See [[doc:7|Plan]] first'
  );
});

test('nested blocks are converted too', () => {
  const [list] = blocksIn([{ type: 'bulletListItem', props: {}, content: text('x'), children: [paragraph('[[flow:3|F]]')] }]);
  assert.equal(list.children[0].type, 'flowLink');
  assert.equal(blocksOut([list])[0].children[0].content[0].text, '[[flow:3|F]]');
});

/** An editor whose Markdown is one paragraph per line. */
function fakeEditor(lines: string[]) {
  let n = 0;
  const fresh = (list: object[]) => list.map((b) => ({ ...b, id: `new${++n}` }));
  let blocks = lines.map((l, i) => paragraph(l, `b${i}`)) as { id: string; content: { text: string }[] }[];
  const editor = {
    get document() {
      return [...blocks];
    },
    tryParseMarkdownToBlocks: (md: string) => md.split('\n').map((l) => paragraph(l)),
    replaceBlocks(old: { id: string }[], next: object[]) {
      const insertedBlocks = fresh(next) as typeof editor.document;
      const at = editor.document.findIndex((b) => b.id === old[0].id);
      blocks.splice(at, old.length, ...insertedBlocks);

      return { insertedBlocks };
    },
    insertBlocks(next: object[], ref: { id: string }, where: 'before' | 'after') {
      const added = fresh(next) as typeof editor.document;
      blocks.splice(editor.document.findIndex((b) => b.id === ref.id) + (where === 'after' ? 1 : 0), 0, ...added);

      return added;
    },
    removeBlocks: (old: { id: string }[]) => void (blocks = blocks.filter((b) => !old.some((o) => o.id === b.id)))
  };

  return editor;
}

const linesOf = (e: ReturnType<typeof fakeEditor>) => e.document.map((b) => b.content[0].text);

test('new Markdown replaces only the blocks that changed', async () => {
  const editor = fakeEditor(['one', 'two', 'three', 'four']);
  const changed = await applyMarkdown(editor, 'zero\none\ntwo and more\nfour', async () => false);
  assert.deepEqual(linesOf(editor), ['zero', 'one', 'two and more', 'four']);
  assert.deepEqual(
    editor.document.filter((b) => b.id.startsWith('b')).map((b) => b.id),
    ['b0', 'b3']
  );
  assert.deepEqual(
    changed!.map((c) => c.from),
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
