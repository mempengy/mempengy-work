import assert from 'node:assert';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { remarkArtifactLinks } from '@mempengy/shared/inline-artifact-links';

/** The parts of an mdast or hast node these checks read. */
interface TreeNode {
  type: string;
  tagName?: string;
  value?: string;
  children: TreeNode[];
  // oxlint-disable-next-line id-denylist -- `data` is the mdast and hast field name
  data?: { hName?: string; hProperties: Record<string, string> };
  properties: Record<string, string>;
}

const codeMarker = `${String.fromCharCode(96)}[[a2ui:30|Literal in code]]${String.fromCharCode(96)}`;
const markdown = [
  `Here's the login page: [[html:27|Login Page — HTML Mockup]] and [[flow:28|Signup Flow]]. Escaped: \\[[a2ui:31\\|Summary UI\\]].`,
  '',
  '**Document:** [[doc:29|Product Brief]]',
  '',
  codeMarker
].join('\n');

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkArtifactLinks);
const tree = (await processor.run(processor.parse(markdown))) as unknown as TreeNode;
const paragraphs = tree.children.filter((node) => node.type === 'paragraph');
const inlineLinks = paragraphs.flatMap((paragraph) => paragraph.children.filter((node) => node.data?.hName === 'pengy-artifact-link'));

assert.deepEqual(
  inlineLinks.map((node) => ({
    id: node.data!.hProperties['data-artifact-id'],
    kind: node.data!.hProperties['data-artifact-kind'],
    title: node.data!.hProperties['data-artifact-title']
  })),
  [
    { id: '27', kind: 'html', title: 'Login Page — HTML Mockup' },
    { id: '28', kind: 'flow', title: 'Signup Flow' },
    { id: '31', kind: 'a2ui', title: 'Summary UI' },
    { id: '29', kind: 'doc', title: 'Product Brief' }
  ]
);
assert.equal(paragraphs[2].children[0].value, '[[a2ui:30|Literal in code]]', 'code spans stay literal');

const hastProcessor = unified().use(remarkParse).use(remarkGfm).use(remarkArtifactLinks).use(remarkRehype);
const hast = (await hastProcessor.run(hastProcessor.parse('Open [[html:27|Login Page]].'))) as unknown as TreeNode;
const renderedLink = hast.children[0].children.find((node) => node.tagName === 'pengy-artifact-link');
assert.equal(renderedLink!.properties['data-artifact-id'], '27');
assert.equal(renderedLink!.properties['data-artifact-kind'], 'html');
assert.equal(renderedLink!.properties['data-artifact-title'], 'Login Page');

console.log('inline artifact links: all checks passed');
