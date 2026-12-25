import assert from 'node:assert/strict';
import test from 'node:test';
import { renderDocumentHtml } from '../../src/main/export/document-html';

test('a document becomes a page with its headings, lists and tables', async () => {
  const html = await renderDocumentHtml('# Brief\n\n- one\n- **two**\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
  assert.match(html, /<h1>Brief<\/h1>/);
  assert.match(html, /<li><strong>two<\/strong><\/li>/);
  assert.match(html, /<table>/);
  assert.match(html, /<th>a<\/th>/);
});

test('raw HTML in a document is dropped, and the page loads nothing', async () => {
  const html = await renderDocumentHtml('Hi <script>alert(1)</script> <img src="https://x.test/a.png">');
  assert.ok(!html.includes('<script>alert'));
  assert.ok(!html.includes('x.test'));
  assert.match(html, /default-src 'none'/);
});
