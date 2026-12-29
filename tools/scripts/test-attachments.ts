import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttachmentStore } from '@mempengy/core/attachments';
import { DatabaseAttachments } from '@mempengy/core/data/database/attachments';
import { storageRegistry } from '@mempengy/core/storage';
import { classify } from '@mempengy/shared/attachments';

let bad = 0;
const ok = (isPassing: boolean, label: string) => (isPassing ? console.log('ok  ', label) : (bad++, console.log('FAIL', label)));
const throws = async (action: () => unknown) => {
  try {
    await action();

    return false;
  } catch {
    return true;
  }
};

const dir = mkdtempSync(join(tmpdir(), 'att-'));
const st = new AttachmentStore(new DatabaseAttachments(storageRegistry.createLazyBlobStore(`file:${dir}`)));
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
const txt = new TextEncoder().encode('# Notes\nhello');

type ContentPart = { type: string; text: string };

const i = await st.add('shot.png', 'image/png', png);
const textFile = await st.add('notes.md', '', txt);
ok(i.kind === 'image' && textFile.kind === 'text', 'kinds');
ok((await st.dataUrl(i.id))!.startsWith('data:image/png;base64,'), 'image data url');
ok(readdirSync(dir).length === 4, 'bytes and metadata kept in the store folder');
ok(await throws(() => st.add('a.bin', 'application/octet-stream', Uint8Array.from([1, 0, 2]))), 'binary refused');
ok(await throws(() => st.add('big.txt', 'text/plain', new Uint8Array(300 * 1024).fill(65))), 'large text refused');
ok(classify('x.JPG', '', 10, new Uint8Array(0)).ok === true, 'image by extension');
ok((await st.get('../../etc/passwd')) === undefined && (await st.dataUrl('nope')) === undefined, 'ids are validated');
const resolved = await st.resolve([
  { ...i, kind: 'text' },
  { id: 'zzz', name: 'x', kind: 'text', mime: '', size: 1 }
]);
const resolvedSingle = await st.resolve([{ ...i, kind: 'text' }]);
ok(resolved.length === 1 && resolvedSingle[0].kind === 'image', 'resolve trusts stored metadata, drops unknown ids');
ok((await st.content('hi', [])) === 'hi', 'no attachments stays a string');
const blocks = (await st.content('what is this?', [textFile, i])) as ContentPart[];
ok(
  blocks[0].text === 'what is this?' &&
    blocks[1].text.includes('<attached_file name="notes.md">') &&
    blocks[1].text.includes('hello') &&
    blocks[2].type === 'image_url',
  'content order: question, text file, picture'
);
const only = (await st.content('', [textFile])) as ContentPart[];
ok(only.length === 1 && only[0].text.includes('hello'), 'attachment-only message');
// documents: text is pulled out when the message is built
const { writeDocx } = await import('@mempengy/core/agent/documents/documents');
const { writeXlsx } = await import('@mempengy/shared/features/office/common/engine/xlsx-writer');
const dd = await st.add('plan.docx', '', await writeDocx('# Budget\n\nTotal is **42**'));
ok(dd.kind === 'document', 'docx is accepted as a document');
const xx = await st.add('t.xlsx', '', await writeXlsx([{ name: 'S', rows: [['a'], [1]] }]));
const dc = (await st.content('summarise', [dd, xx])) as ContentPart[];
ok(
  dc[1].text.includes('<attached_file name="plan.docx">') &&
    dc[1].text.includes('# Budget') &&
    dc[1].text.includes('Total is 42') &&
    dc[2].text.includes('--- Sheet: S ---'),
  'document text is inlined'
);
const broken = await st.add('bad.pdf', '', new TextEncoder().encode('not really a pdf'));
ok(((await st.content('', [broken])) as ContentPart[])[0].text.includes('Could not read this file'), 'unreadable document explained, not thrown');
const longDoc = await st.add(
  'long.docx',
  '',
  await writeDocx(Array.from({ length: 4000 }, (_, lineIndex) => `Line number ${lineIndex} of the report`).join('\n\n'))
);
ok(((await st.content('', [longDoc])) as ContentPart[])[0].text.includes('Cut at 50000 characters'), 'long document is cut with a pointer to read_document');
ok(!classify('big.pdf', '', 31 * 1024 * 1024, new Uint8Array(0)).ok, 'oversized document refused');
await st.remove(i.id);
ok((await st.get(i.id)) === undefined, 'remove');
console.log(bad ? `${bad} failed` : 'attachments: all checks passed');
process.exit(bad ? 1 : 0);
