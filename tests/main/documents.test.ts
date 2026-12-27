import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { extractText } from '../../src/main/agent/documents/documents';
import { partialString } from '../../src/shared/partial';

const slideXml = (...paras: string[]) => `<p:sld>${paras.map((paragraph) => `<a:p><a:r><a:t>${paragraph}</a:t></a:r></a:p>`).join('')}</p:sld>`;

async function deck(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, xml] of Object.entries(files)) {
    zip.file(name, xml);
  }

  return zip.generateAsync({ type: 'nodebuffer' });
}

test('slides come out in numeric order, with notes after their slide', async () => {
  const buf = await deck({
    'ppt/slides/slide10.xml': slideXml('Ten'),
    'ppt/slides/slide2.xml': slideXml('Two'),
    'ppt/slides/slide1.xml': slideXml('One'),
    'ppt/notesSlides/notesSlide2.xml': slideXml('Remember the demo', '2')
  });
  assert.equal(
    await extractText(buf, 'pptx'),
    ['--- Slide 1 ---\nOne', '--- Slide 2 ---\nTwo\n[Notes] Remember the demo', '--- Slide 3 ---\nTen'].join('\n\n')
  );
});

test('a file with no slides is refused, not read as empty', async () => {
  await assert.rejects(extractText(await deck({ 'ppt/other.xml': '<x/>' }), 'pptx'), /no slides/);
});

test('XML entities decode, and a number that is not a code point is left as written', async () => {
  const buf = await deck({ 'ppt/slides/slide1.xml': slideXml('A &amp; B &#65; &#x42; &#x110000; &#99999999999;') });
  assert.equal(await extractText(buf, 'pptx'), '--- Slide 1 ---\nA & B A B &#x110000; &#99999999999;');
});

test('a broken \\u escape in streamed JSON keeps the letter instead of inventing a character', () => {
  assert.deepEqual(partialString('{"a":"x\\uzzzzy"', 'a'), { value: 'xuzzzzy', closed: true });
  assert.deepEqual(partialString('{"a":"\\u0041"}', 'a'), { value: 'A', closed: true });
  assert.deepEqual(partialString('{"a":"p\\u00', 'a'), { value: 'p', closed: false }); // cut in half: wait for the rest
});
