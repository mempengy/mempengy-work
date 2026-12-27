import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { theme } from '@mempengy/themes/active';

const { ink, muted, panel, rule, link } = theme.colors.print;

const PAGE_STYLE = `
  @page { margin: 20mm; }
  body { font: 11pt/1.55 -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif; color: ${ink}; }
  h1, h2, h3, h4 { line-height: 1.25; margin: 1.4em 0 0.5em; page-break-after: avoid; }
  h1 { font-size: 22pt; margin-top: 0; }
  h2 { font-size: 16pt; }
  h3 { font-size: 13pt; }
  p, ul, ol, blockquote, pre, table { margin: 0 0 0.9em; }
  code, pre { font-family: Menlo, Consolas, monospace; font-size: 9.5pt; }
  pre { background: ${panel}; padding: 10px 12px; border-radius: 4px; white-space: pre-wrap; }
  blockquote { border-left: 3px solid ${rule}; padding-left: 12px; color: ${muted}; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid ${rule}; padding: 4px 8px; text-align: left; vertical-align: top; }
  th { background: ${panel}; }
  tr, img { page-break-inside: avoid; }
  a { color: ${link}; }
`;

/** A document's Markdown as one standalone page of HTML. Raw HTML in the text is dropped, and no scripts or pictures are loaded. */
export async function renderDocumentHtml(markdown: string): Promise<string> {
  const body = await unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeStringify).process(markdown);

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>${PAGE_STYLE}</style></head><body>${String(body)}</body></html>`;
}
