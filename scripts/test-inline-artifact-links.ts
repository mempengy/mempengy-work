import assert from 'node:assert';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { remarkArtifactLinks } from '../src/shared/inline-artifact-links';

const codeMarker = `${String.fromCharCode(96)}[[a2ui:30|Literal in code]]${String.fromCharCode(96)}`;
const markdown = [
  `Here's the login page: [[html:27|Login Page — HTML Mockup]] and [[flow:28|Signup Flow]]. Escaped: \\[[a2ui:31\\|Summary UI\\]].`,
  '',
  '**Document:** [[doc:29|Product Brief]]',
  '',
  codeMarker
].join('\n');

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkArtifactLinks);
const tree: any = await processor.run(processor.parse(markdown));
const paragraphs = tree.children.filter((node: any) => node.type === 'paragraph');
const inlineLinks = paragraphs.flatMap((p: any) => p.children.filter((node: any) => node.data?.hName === 'pengy-artifact-link'));

assert.deepEqual(
  inlineLinks.map((node: any) => ({
    id: node.data.hProperties['data-artifact-id'],
    kind: node.data.hProperties['data-artifact-kind'],
    title: node.data.hProperties['data-artifact-title']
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
const hast: any = await hastProcessor.run(hastProcessor.parse('Open [[html:27|Login Page]].'));
const renderedLink = hast.children[0].children.find((node: any) => node.tagName === 'pengy-artifact-link');
assert.equal(renderedLink.properties['data-artifact-id'], '27');
assert.equal(renderedLink.properties['data-artifact-kind'], 'html');
assert.equal(renderedLink.properties['data-artifact-title'], 'Login Page');

console.log('inline artifact links: all checks passed');
